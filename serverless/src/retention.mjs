import { DeleteCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { AdminDeleteUserCommand, AdminGetUserCommand, CognitoIdentityProviderClient } from "@aws-sdk/client-cognito-identity-provider";
import { store } from "./store.mjs";

const cognito = new CognitoIdentityProviderClient({});
const TableName = process.env.TABLE_NAME;
const day = 86400;

// Only temporary keys are eligible. Never use age alone to delete care records.
function temporary(pk, sk) {
  if (pk === "FEEDBACK" || pk === "DELETION_RECEIPT") return true;
  if (pk.startsWith("USER#")) return /^(USAGE|CHAT)#/.test(sk);
  if (pk.startsWith("FAMILY#")) return /^(CAMERA_CODE|REQUEST|NOTIFICATION_SENT)#/.test(sk);
  if (pk.startsWith("CAMERA#")) return sk === "META" || /^(SIGNAL|VIEWER)#/.test(sk);
  return pk.startsWith("INVITE#") && sk === "META";
}

async function sweep(now) {
  let cursor, removed = 0;
  do {
    const page = await store.client.send(new ScanCommand({
      TableName, ExclusiveStartKey:cursor, ProjectionExpression:"pk, sk, expiresAtEpoch",
      FilterExpression:"expiresAtEpoch <= :now", ExpressionAttributeValues:{":now":now},
    }));
    for (const {pk,sk,expiresAtEpoch} of page.Items ?? []) {
      if (!temporary(pk,sk) || !Number.isSafeInteger(expiresAtEpoch)) continue;
      try {
        // TTL may already have removed it or a user may have renewed it.
        await store.client.send(new DeleteCommand({TableName, Key:{pk,sk},
          ConditionExpression:"expiresAtEpoch = :expiry",
          ExpressionAttributeValues:{":expiry":expiresAtEpoch}}));
        removed++;
      } catch (error) {
        if (error.name !== "ConditionalCheckFailedException") throw error;
      }
    }
    cursor = page.LastEvaluatedKey;
  } while (cursor);
  return removed;
}

async function finish(row, now) {
  const key = {pk:"USER#"+row.sk, sk:"WITHDRAWAL"};
  const lock = await store.get(key.pk,key.sk);
  if (!row.databaseCleanedAt || !row.reviewedAt || !row.requestedAt || lock?.requestedAt !== row.requestedAt ||
      (await store.query(key.pk,{consistent:true})).some(item=>item.sk!==key.sk)) {
    throw Error("Review required");
  }
  // Use the immutable Cognito sub, never an email that could have been reused.
  const account = {UserPoolId:process.env.USER_POOL_ID, Username:row.sk};
  try {
    const user = await cognito.send(new AdminGetUserCommand(account));
    if (!user.UserAttributes?.some(a=>a.Name==="sub" && a.Value===row.sk)) throw Error("Account mismatch");
    await cognito.send(new AdminDeleteUserCommand({...account,Username:user.Username}));
  } catch (error) {
    if (error.name !== "UserNotFoundException") throw error;
  }
  const actions = [
    {delete:{Key:{pk:"WITHDRAWALS",sk:row.sk},ConditionExpression:"#s = :ready AND requestedAt = :at",
      ExpressionAttributeNames:{"#s":"status"},ExpressionAttributeValues:{":ready":"READY",":at":row.requestedAt}}},
    {update:{Key:key,UpdateExpression:"SET expiresAtEpoch = :ttl",ConditionExpression:"requestedAt = :at",
      ExpressionAttributeValues:{":ttl":now+2*day,":at":row.requestedAt}}}
  ];
  if (row.receiptHash) actions.push({put:{pk:"DELETION_RECEIPT",sk:row.receiptHash,
    status:"COMPLETED",completedAt:new Date().toISOString(),expiresAtEpoch:now+30*day}});
  await store.transact(actions);
}

export async function handler() {
  const now = Math.floor(Date.now()/1000);
  const counts = {completed:0,overdue:0,failed:0};
  for (const row of await store.query("WITHDRAWALS",{consistent:true})) {
    if (row.status==="PENDING" && Date.parse(row.requestedAt) <= (now-6*day)*1000) counts.overdue++;
    if (row.status!=="READY") continue;
    try { await finish(row,now); counts.completed++; }
    catch (error) { counts.failed++; console.error("Withdrawal cleanup failed",error.name); }
  }
  counts.expired = await sweep(now);
  console.info("Retention summary",counts);
  if (counts.failed || counts.overdue) throw Error("Withdrawal review required");
  return counts;
}
