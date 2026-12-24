import { createHash } from "node:crypto";
import { store } from "./store.mjs";
import { nowIso, problem, requireString, seoulDate, uuid } from "./domain.mjs";

const version = 1;
const liveConsent = item => enabled(item,"ai") && item.aiVersion === 2;
const expiry = days => Math.floor(Date.now()/1000) + days*86400;
const enabled = (item, field) => item?.version === version && item[field] === true;

async function familyAiAllowed(familyId) {
  const grant = await store.get("FAMILY#"+familyId,"AI_ACCESS");
  return enabled(grant,"familyAi") && !!grant.subject &&
    !(await store.get("USER#"+grant.subject,"WITHDRAWAL"));
}

export async function preferences(subject, familyId, owner, input) {
  const pk = "USER#"+subject;
  if (input) {
    if (input.version !== version || typeof input.ai !== "boolean" || typeof input.voice !== "boolean")
      throw problem(400, "Invalid preferences");
    const audit = { subject, version, updatedAt: nowIso() };
    const actions = [{put:{pk, sk:"CONSENT", ai:input.ai, aiVersion:input.aiVersion === 2 ? 2 : 1, voice:input.voice, ...audit}}];
    if (input.familyAi !== undefined) {
      if (!owner || !familyId || typeof input.familyAi !== "boolean") throw problem(403,"Owner required");
      actions.push({put:{pk:"FAMILY#"+familyId,sk:"AI_ACCESS",familyAi:input.familyAi,...audit}});
    }
    await store.transact(actions);
  }
  const personal = await store.get(pk,"CONSENT");
  return { version, owner, familyAi:familyId ? await familyAiAllowed(familyId) : false, ai:liveConsent(personal), voice:enabled(personal,"voice"),
    archive:false };
}

export async function reserve(subject, kind, familyId, external = true) {
  const pk = "USER#"+subject;
  const consent = await store.get(pk,"CONSENT");
  if (kind==="ai" && (!liveConsent(consent) || !await familyAiAllowed(familyId))) {
    if (!external) return null;
    throw problem(412,"설정에서 가족 AI 허용과 개인 AI 동의를 확인해 주세요.");
  }
  if (!enabled(consent,kind))
    throw problem(412,"설정에서 외부 전송 동의를 확인해 주세요.");
  if (!external) return consent.updatedAt;
  const limit = Number(kind==="ai" ? process.env.AI_DAILY_LIMIT ?? 20 : process.env.VOICE_DAILY_LIMIT ?? 50);
  if (!Number.isSafeInteger(limit) || limit < 1) throw problem(503,"현재 이용이 제한되어 있어요.");
  try {
    await store.update({pk,sk:"USAGE#"+seoulDate(new Date())+"#"+kind},
      "SET expiresAtEpoch = :ttl ADD #used :one", {":ttl":expiry(3),":one":1,":limit":limit},
      {"#used":"used"}, "attribute_not_exists(#used) OR #used < :limit");
  } catch (error) {
    if (error.name==="ConditionalCheckFailedException") throw problem(429,"오늘 이용 횟수를 모두 사용했어요. 한국 시간 자정에 초기화돼요.");
    throw error;
  }
  return consent.updatedAt;
}

export async function feedback(subject, input) {
  const message = requireString(input.message,"message",1500);
  const id = uuid();
  await store.put({pk:"FEEDBACK",sk:nowIso()+"#"+id,subject,message,expiresAtEpoch:expiry(90)});
  return {id};
}

function receiptHash(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value))
    throw problem(400,"Invalid receipt");
  return createHash("sha256").update(value).digest("hex");
}

export async function withdrawalStatus(input) {
  const row = await store.get("DELETION_RECEIPT",receiptHash(input.receipt));
  if (!row || row.expiresAtEpoch <= Date.now()/1000) throw problem(404,"Receipt not found");
  return {status:row.status,completedAt:row.completedAt};
}

export async function withdraw(subject,input,username) {
  if (input.confirm !== "탈퇴") throw problem(400,"Confirmation required");
  const pk = "USER#"+subject;
  const requestedAt = nowIso();
  const receipt = input.receipt ?? uuid();
  const hash = receiptHash(receipt);
  await store.transact([
    {put:{pk,sk:"WITHDRAWAL",requestedAt},conditionExpression:"attribute_not_exists(pk)"},
    {put:{pk:"WITHDRAWALS",sk:subject,username,requestedAt,receiptHash:hash,status:"PENDING"}},
    {put:{pk:"DELETION_RECEIPT",sk:hash,status:"PENDING"},conditionExpression:"attribute_not_exists(pk)"},
    {delete:{Key:{pk,sk:"CONSENT"}}}
  ]);
  return {status:"PENDING",receipt};
}
