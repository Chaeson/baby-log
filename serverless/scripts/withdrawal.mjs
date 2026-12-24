import { ScanCommand } from "@aws-sdk/lib-dynamodb";
import { pathToFileURL } from "node:url";
import { removePushDevices } from "../src/push.mjs";
import { store } from "../src/store.mjs";

// Offline only. Keep membership links until the final transaction so interrupted runs can resume.
export function deletionPlan(items, subject) {
  const user = "USER#" + subject;
  const own = items.filter(row => row.pk === user);
  if (!own.some(row => row.sk === "WITHDRAWAL") ||
      !items.some(row => row.pk === "WITHDRAWALS" && row.sk === subject))
    throw Error("No pending withdrawal");
  const links = own.filter(row => row.sk.startsWith("MEMBER#"));
  const sole = new Set();
  const mirrors = [];
  for (const link of links) {
    const members = items.filter(row => row.pk === "FAMILY#"+link.familyId && row.sk.startsWith("MEMBER#"));
    const mine = members.find(row => row.subject === subject && row.sk === "MEMBER#"+link.userId);
    if (!mine || mine.role !== link.role) throw Error("Resolve membership mismatch first");
    if (members.length === 1 && mine.role === "OWNER") sole.add(link.familyId);
    else if (mine.role === "OWNER" || !members.some(row => row.role === "OWNER"))
      throw Error("Resolve shared ownership before deletion");
    mirrors.push(mine);
  }
  const ids = new Set(links.map(link=>link.userId).filter(Boolean));
  const sessions = new Set(items.filter(row=>row.ownerSubject===subject && row.pk.startsWith("CAMERA#")).map(row=>row.pk));
  const final = [...links,...mirrors];
  const remove = items.filter(row => {
    if (final.includes(row)) return false;
    if (row.pk === user) return row.sk !== "WITHDRAWAL";
    if (row.pk === "FEEDBACK") return row.subject === subject;
    if (sessions.has(row.pk) || (row.sessionId && sessions.has("CAMERA#"+row.sessionId))) return true;
    if (row.pk.startsWith("CAMERA#") && (ids.has(row.userId) || ids.has(row.fromUserId))) return true;
    if (row.pk.startsWith("INVITE#") && ids.has(row.usedBy)) return true;
    if (row.pk.startsWith("FAMILY#")) return sole.has(row.pk.slice(7)) ||
      (["ARCHIVE","AI_ACCESS"].includes(row.sk) && row.subject === subject);
    return /^(CHILD|SLEEP|INVITE|CAMERA)#/.test(row.pk) && sole.has(row.familyId);
  });
  const key = ({pk,sk}) => ({pk,sk});
  return { soleFamilies:[...sole], remove:remove.map(key), final:final.map(key) };
}

async function main() {
  const [subject,flag,confirmation] = process.argv.slice(2);
  const TableName = process.env.TABLE_NAME;
  if (!TableName || !/^[a-f0-9-]{36}$/i.test(subject ?? "")) throw Error("Set TABLE_NAME and supply Cognito sub");
  const items = [];
  let ExclusiveStartKey;
  do {
    const result = await store.client.send(new ScanCommand({
      TableName, ExclusiveStartKey, ConsistentRead:true,
      ProjectionExpression:"pk, sk, familyId, userId, ownerSubject, fromUserId, sessionId, usedBy, #subject, #role",
      ExpressionAttributeNames:{"#subject":"subject","#role":"role"},
    }));
    items.push(...(result.Items ?? []));
    ExclusiveStartKey = result.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  const plan = deletionPlan(items,subject);
  console.log({TableName,soleFamilies:plan.soleFamilies,rows:plan.remove.length+plan.final.length});
  if (!flag) return;
  if (confirmation !== TableName+"/"+subject) throw Error("Confirmation mismatch");
  const queue = {pk:"WITHDRAWALS",sk:subject};
  if (flag === "--approve-reviewed") {
    if (plan.remove.length || plan.final.length) throw Error("Database cleanup incomplete");
    await store.update(queue,"SET #s = :ready, reviewedAt = :now",
      {":ready":"READY",":pending":"PENDING",":now":new Date().toISOString()},
      {"#s":"status"},"#s = :pending AND attribute_exists(databaseCleanedAt)");
    console.log("Reviewed account queued for deletion.");
    return;
  }
  if (flag !== "--apply-offline") throw Error("Unknown action");
  for (const link of items.filter(row=>row.pk==="USER#"+subject && row.sk.startsWith("MEMBER#"))) {
    await removePushDevices(link.familyId,subject);
  }
  for (const row of plan.remove) await store.delete(row.pk,row.sk);
  if (plan.final.length) await store.transact(plan.final.map(Key=>({delete:{Key}})));
  await store.update(queue,"SET databaseCleanedAt = :now",{":now":new Date().toISOString(),":pending":"PENDING"},
    {"#s":"status"},"#s = :pending");
  console.log("Database pass complete. Queue and access block retained for external cleanup.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
