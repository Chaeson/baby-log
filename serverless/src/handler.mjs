import { createHash, randomBytes } from "node:crypto";
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { GetSignalingChannelEndpointCommand, KinesisVideoClient } from "@aws-sdk/client-kinesis-video";
import { GetIceServerConfigCommand, KinesisVideoSignalingClient } from "@aws-sdk/client-kinesis-video-signaling";
import { notifyFamily, pushAvailable, registerPushDevice, removePushDevices } from "./push.mjs";
import { preferences, reserve, feedback, withdraw, withdrawalStatus } from "./privacy.mjs";
import Busboy from "busboy";
import { store } from "./store.mjs";
import { liveAnswer, recentTurns } from "./live-ai.mjs";
import {
  clampMemo,
  eventKey,
  minutesBetween,
  nowIso,
  problem,
  publicChild,
  requireDate,
  requireInstant,
  requireNumber,
  requireString,
  requireUuid,
  seoulDate,
  seoulDayBounds,
  uuid,
} from "./domain.mjs";

const authRequired = process.env.AUTH_REQUIRED !== "false";
const allowedOrigin = process.env.WEB_ALLOWED_ORIGIN ?? "http://127.0.0.1:3000";
const nativeAllowedOrigins = new Set(["capacitor://localhost", "https://localhost", "http://localhost"]);
const authTokenUrl = process.env.AUTH_TOKEN_URL ?? "";
const authClientId = process.env.AUTH_CLIENT_ID ?? "";
const authRedirectUri = process.env.AUTH_REDIRECT_URI ?? "";
const legacyAuthRedirectUri = process.env.AUTH_LEGACY_REDIRECT_URI ?? "";
const nativeAuthRedirectUri = process.env.AUTH_NATIVE_REDIRECT_URI ?? "";
const openAiParameterName = process.env.OPENAI_PARAMETER_NAME ?? "/twinlog/openai-api-key";
const ssm = new SSMClient({});
const kinesisVideo = new KinesisVideoClient({});
const cameraSignalingChannelArn = process.env.CAMERA_SIGNALING_CHANNEL_ARN ?? "";
let cachedOpenAiKey;

export function setOpenAiKeyForTest(value) {
  if (process.env.NODE_ENV !== "test") throw new Error("Test-only key injection is disabled");
  cachedOpenAiKey = value;
}

function response(statusCode, body) {
  const headers = {
    "access-control-allow-origin": allowedOrigin,
    "access-control-allow-headers": "authorization,content-type",
    "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    "access-control-max-age": "600",
    "cache-control": "no-store",
    vary: "Origin",
  };
  if (statusCode !== 204) headers["content-type"] = "application/json; charset=utf-8";
  return {
    statusCode,
    headers,
    body: statusCode === 204 ? "" : JSON.stringify(body),
  };
}

function withCors(event, result) {
  const origin = event.headers?.origin ?? event.headers?.Origin;
  if (origin && (origin === allowedOrigin || nativeAllowedOrigins.has(origin))) {
    result.headers["access-control-allow-origin"] = origin;
  }
  return result;
}

function bodyOf(event) {
  if (!event.body) return {};
  try {
    return JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body);
  } catch {
    throw problem(400, "Request body must be valid JSON");
  }
}

async function exchangeAuthCode(event) {
  if (!authTokenUrl.startsWith("https://") || !authClientId || !authRedirectUri.startsWith("https://")) {
    throw problem(503, "로그인 연결 설정이 필요합니다");
  }
  const body = bodyOf(event);
  const redirectUri = body.redirectUri ?? authRedirectUri;
  if (![authRedirectUri, legacyAuthRedirectUri, nativeAuthRedirectUri].filter(Boolean).includes(redirectUri)) throw problem(400, "로그인 주소가 등록되지 않았습니다");
  const code = requireString(body.code, "code", 2048);
  const codeVerifier = requireString(body.codeVerifier, "codeVerifier", 128);
  if (codeVerifier.length < 43 || !/^[A-Za-z0-9._~-]+$/.test(codeVerifier)) {
    throw problem(400, "codeVerifier is invalid");
  }
  const upstream = await fetch(authTokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: authClientId,
      redirect_uri: redirectUri,
      code,
      code_verifier: codeVerifier,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!upstream.ok) {
    if (upstream.status === 400) throw problem(400, "로그인 코드가 만료됐거나 이미 사용됐습니다");
    throw problem(502, "로그인 서비스가 요청을 처리하지 못했습니다");
  }
  const result = await upstream.json();
  if (typeof result.id_token !== "string" || typeof result.expires_in !== "number") {
    throw problem(502, "로그인 응답을 확인할 수 없습니다");
  }
  return { idToken: result.id_token, ...(typeof result.refresh_token === "string" ? { refreshToken: result.refresh_token } : {}), expiresIn: result.expires_in };
}

async function refreshAuthSession(event) {
  if (!authTokenUrl.startsWith("https://") || !authClientId) throw problem(503, "로그인 연결 설정이 필요합니다");
  const refreshToken = requireString(bodyOf(event).refreshToken, "refreshToken", 4096);
  const upstream = await fetch(authTokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: authClientId, refresh_token: refreshToken }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!upstream.ok) {
    if (upstream.status === 400) throw problem(401, "로그인이 만료됐어요. 다시 로그인해 주세요");
    throw problem(502, "로그인 서비스가 요청을 처리하지 못했습니다");
  }
  const result = await upstream.json();
  if (typeof result.id_token !== "string" || typeof result.expires_in !== "number") throw problem(502, "로그인 응답을 확인할 수 없습니다");
  return { idToken: result.id_token, expiresIn: result.expires_in };
}

async function openAiKey() {
  if (cachedOpenAiKey) return cachedOpenAiKey;
  try {
    const result = await ssm.send(new GetParameterCommand({ Name: openAiParameterName, WithDecryption: true }));
    cachedOpenAiKey = result.Parameter?.Value;
  } catch (error) {
    if (error.name === "ParameterNotFound") throw problem(503, "OpenAI 연결 설정이 필요합니다");
    throw error;
  }
  if (!cachedOpenAiKey) throw problem(503, "OpenAI 연결 설정이 필요합니다");
  return cachedOpenAiKey;
}

function audioPart(event) {
  const contentType = event.headers?.["content-type"] ?? event.headers?.["Content-Type"];
  if (!contentType?.toLowerCase().startsWith("multipart/form-data")) throw problem(400, "multipart audio is required");
  const raw = Buffer.from(event.body ?? "", event.isBase64Encoded ? "base64" : "utf8");
  if (!raw.length || raw.length > 8 * 1024 * 1024) throw problem(400, "audio must be between 1 byte and 8 MiB");
  return new Promise((resolve, reject) => {
    let audio;
    let tooLarge = false;
    const parser = Busboy({ headers: { "content-type": contentType }, limits: { files: 1, fileSize: 7 * 1024 * 1024, fields: 2 } });
    parser.on("file", (name, stream, info) => {
      if (name !== "audio") {
        stream.resume();
        return;
      }
      const chunks = [];
      stream.on("data", (chunk) => chunks.push(chunk));
      stream.on("limit", () => { tooLarge = true; });
      stream.on("end", () => {
        audio = { bytes: Buffer.concat(chunks), filename: info.filename || "voice.webm", mimeType: info.mimeType || "application/octet-stream" };
      });
    });
    parser.on("error", () => reject(problem(400, "audio upload is invalid")));
    parser.on("finish", () => {
      if (tooLarge) reject(problem(400, "audio exceeds 7 MiB"));
      else if (!audio?.bytes.length) reject(problem(400, "audio part is required"));
      else resolve(audio);
    });
    parser.end(raw);
  });
}

async function transcribe(event) {
  subjectOf(event);
  const audio = await audioPart(event);
  const allowed = ["audio/webm", "audio/mp4", "audio/ogg", "audio/mpeg", "audio/wav", "audio/x-wav", "application/ogg"];
  if (!allowed.includes(audio.mimeType.toLowerCase())) throw problem(400, "audio type is not supported");
  const extension = audio.filename.toLowerCase().match(/\.[a-z0-9]+$/)?.[0];
  if (!extension || ![".webm", ".mp4", ".m4a", ".ogg", ".mp3", ".mpeg", ".wav"].includes(extension) || audio.filename.length > 120) {
    throw problem(400, "audio filename is not supported");
  }
  const form = new FormData();
  await reserve(subjectOf(event), "voice");
  form.append("model", "gpt-4o-mini-transcribe");
  form.append("prompt", "한국어 육아 기록입니다. 자주 쓰는 단어는 분유, 수유, 소변, 대변, 응가, 수면, 첫째, 둘째입니다. 수유량은 40ml, 90ml, 120ml처럼 숫자로 적어 주세요. 들린 내용을 그대로 옮기고 내용을 지어내지 마세요.");
  form.append("file", new Blob([audio.bytes], { type: audio.mimeType }), audio.filename);
  const upstream = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${await openAiKey()}` },
    body: form,
    signal: AbortSignal.timeout(15_000),
  });
  if (!upstream.ok) {
    if (upstream.status === 401 || upstream.status === 403) throw problem(503, "음성 인식 API 키를 확인해 주세요");
    throw problem(502, "음성 인식 서비스가 요청을 처리하지 못했습니다");
  }
  const result = await upstream.json();
  if (typeof result.text !== "string" || !result.text.trim()) throw problem(502, "음성 인식 결과를 확인할 수 없습니다");
  return { text: result.text.trim(), model: "gpt-4o-mini-transcribe" };
}

async function liveAiAnswer(event, familyId) {
  const body = bodyOf(event);
  const question = requireString(body.question, "question", 1200);
  const scope = body.scope === "CHILD" ? "CHILD" : body.scope === "FAMILY" ? "FAMILY" : null;
  if (!scope) throw problem(400, "scope must be CHILD or FAMILY");
  const days = body.days;
  if (days !== undefined && (!Number.isInteger(days) || days < 1 || days > 30)) throw problem(400,"Invalid days");
  const { children } = await familyAndChildren(event, familyId);
  const childId = scope === "CHILD" ? requireUuid(body.childId, "childId") : null;
  if (childId && !children.some(child => child.id === childId)) throw problem(403,"Family access denied");
  if (!children.length) throw problem(400,"아이를 먼저 등록해 주세요.");
  const subject = subjectOf(event);
  return liveAnswer({ familyId, subject, childId, children, question, days, openAiKey,
    authorize: external => reserve(subject, "ai", familyId, external) });
}

function subjectOf(event) {
  if (!authRequired) return "00000000-0000-4000-8000-000000000001";
  const subject = event.requestContext?.authorizer?.jwt?.claims?.sub;
  if (!subject) throw problem(401, "Login required");
  return String(subject);
}

async function initializeSession(event) {
  const subject = subjectOf(event);
  const pk = `USER#${subject}`;
  let user = await store.get(pk, "PROFILE");
  if (!user) {
    user = { pk, sk: "PROFILE", entity: "USER", id: uuid(), authSubject: subject, displayName: "보호자", createdAt: nowIso() };
    try {
      await store.put(user, "attribute_not_exists(pk)");
    } catch (error) {
      if (error.name !== "ConditionalCheckFailedException") throw error;
      user = await store.get(pk, "PROFILE");
    }
  }
  const primaryFamily = await store.get(pk, "PRIMARY_FAMILY");
  return { userId: user.id, familyId: primaryFamily?.familyId ?? null };
}

async function membership(event, familyId, requiredRole) {
  requireUuid(familyId, "familyId");
  const subject = subjectOf(event);
  if (!authRequired) return { subject, role: "OWNER", familyId };
  const member = await store.get(`USER#${subject}`, `MEMBER#${familyId}`);
  if (!member) throw problem(403, "Family access denied");
  if (requiredRole && member.role !== requiredRole) throw problem(403, "Family owner required");
  return member;
}

async function familyAndChildren(event, familyId) {
  await membership(event, familyId);
  const family = await store.get(`FAMILY#${familyId}`, "META");
  if (!family) throw problem(404, "Family not found");
  const children = (await store.query(`FAMILY#${familyId}`, { prefix: "CHILD#", consistent: true }))
    .sort((a, b) => a.birthOrder - b.birthOrder);
  return { family, children };
}

async function setupFamily(event) {
  const subject = subjectOf(event);
  const user = await store.get(`USER#${subject}`, "PROFILE");
  if (!user) throw problem(403, "Initialize session first");
  const existing = await store.query(`USER#${subject}`, { prefix: "MEMBER#" });
  if (existing.length) throw problem(409, "이미 연결된 가족이 있습니다");

  const body = bodyOf(event);
  const name = requireString(body.name, "name");
  if (!Array.isArray(body.children) || body.children.length > 8) {
    throw problem(400, "children must be an array with at most 8 items");
  }
  const orders = body.children.map((child) => requireNumber(child.birthOrder, "birthOrder", 1, 8));
  if (new Set(orders).size !== orders.length) throw problem(400, "Birth orders must be unique");

  const familyId = uuid();
  const createdAt = nowIso();
  const family = { pk: `FAMILY#${familyId}`, sk: "META", entity: "FAMILY", id: familyId, name, createdAt, updatedAt: createdAt };
  const children = body.children.map((child, index) => {
    const id = uuid();
    return {
      pk: family.pk,
      sk: `CHILD#${String(orders[index]).padStart(2, "0")}#${id}`,
      entity: "CHILD",
      id,
      familyId,
      name: requireString(child.name, "child.name"),
      nickname: child.nickname ? requireString(child.nickname, "child.nickname") : null,
      birthOrder: orders[index],
      birthDate: child.birthDate ? requireDate(child.birthDate, "child.birthDate") : null,
      createdAt,
      updatedAt: createdAt,
    };
  });
  const member = { role: "OWNER", familyId, userId: user.id, subject, createdAt };
  await store.transact([
    { put: family, conditionExpression: "attribute_not_exists(pk)" },
    ...children.flatMap((child) => [
      { put: child, conditionExpression: "attribute_not_exists(pk) AND attribute_not_exists(sk)" },
      { put: { ...child, pkFamily: child.pk, skFamily: child.sk, pk: `CHILD#${child.id}`, sk: "META" }, conditionExpression: "attribute_not_exists(pk)" },
    ]),
    { put: { pk: `USER#${subject}`, sk: "PRIMARY_FAMILY", entity: "PRIMARY_FAMILY", familyId, createdAt }, conditionExpression: "attribute_not_exists(pk) AND attribute_not_exists(sk)" },
    { put: { pk: `USER#${subject}`, sk: `MEMBER#${familyId}`, entity: "MEMBERSHIP", ...member }, conditionExpression: "attribute_not_exists(pk) AND attribute_not_exists(sk)" },
    { put: { pk: `FAMILY#${familyId}`, sk: `MEMBER#${user.id}`, entity: "MEMBERSHIP", ...member }, conditionExpression: "attribute_not_exists(pk) AND attribute_not_exists(sk)" },
  ]);
  return { family: { id: family.id, name: family.name, createdAt }, children: children.map(publicChild) };
}

async function registerChild(event, familyId) {
  await membership(event, familyId);
  const body = bodyOf(event);
  const order = requireNumber(body.birthOrder, "birthOrder", 1, 8);
  const existing = await store.query(`FAMILY#${familyId}`, { prefix: `CHILD#${String(order).padStart(2, "0")}#` });
  if (existing.length) throw problem(409, `Birth order ${order} already exists in this family`);
  const id = uuid();
  const createdAt = nowIso();
  const child = {
    pk: `FAMILY#${familyId}`,
    sk: `CHILD#${String(order).padStart(2, "0")}#${id}`,
    entity: "CHILD",
    id,
    familyId,
    name: requireString(body.name, "name"),
    nickname: body.nickname ? requireString(body.nickname, "nickname") : null,
    birthOrder: order,
    birthDate: body.birthDate ? requireDate(body.birthDate, "birthDate") : null,
    createdAt,
    updatedAt: createdAt,
  };
  await store.transact([
    { put: child, conditionExpression: "attribute_not_exists(pk) AND attribute_not_exists(sk)" },
    { put: { ...child, pkFamily: child.pk, skFamily: child.sk, pk: `CHILD#${id}`, sk: "META" }, conditionExpression: "attribute_not_exists(pk)" },
  ]);
  return publicChild(child);
}

async function updateChild(event, familyId, childId) {
  await membership(event, familyId);
  requireUuid(childId, "childId");
  const child = await store.get(`CHILD#${childId}`, "META");
  if (!child || child.familyId !== familyId) throw problem(404, "Child not found");
  const input = bodyOf(event);
  if (!Object.hasOwn(input, "birthDate")) throw problem(400, "birthDate is required");
  const birthDate = input.birthDate === null || input.birthDate === "" ? null : requireDate(input.birthDate, "birthDate");
  const updatedAt = nowIso();
  const updated = { ...child, birthDate, updatedAt };
  const familyRecord = await store.get(child.pkFamily, child.skFamily);
  if (!familyRecord) throw problem(404, "Child not found");
  await store.transact([{ put: updated }, { put: { ...familyRecord, birthDate, updatedAt } }]);
  return publicChild(updated);
}

async function childForEvent(event, childId) {
  requireUuid(childId, "childId");
  const child = await store.get(`CHILD#${childId}`, "META");
  if (!child) throw problem(404, "Child not found");
  await membership(event, child.familyId);
  return child;
}

async function activeFormula(familyId) {
  return store.get(`FAMILY#${familyId}`, "FORMULA#ACTIVE");
}

function feedingPowder(can, amountMl) {
  if (!can) return null;
  return Math.round((amountMl * can.product.scoopWeightG / can.product.waterMlPerScoop) * 1000) / 1000;
}

async function recordFeeding(event, input = bodyOf(event)) {
  const child = await childForEvent(event, input.childId);
  const amountMl = requireNumber(input.amountMl, "amountMl", 1, 2000);
  const id = uuid();
  const createdAt = nowIso();
  const occurredAt = input.occurredAt ? requireInstant(input.occurredAt, "occurredAt") : createdAt;
  const can = await activeFormula(child.familyId);
  const item = {
    pk: `FAMILY#${child.familyId}`,
    sk: eventKey(occurredAt, id),
    entity: "EVENT",
    eventType: "FEEDING",
    id,
    familyId: child.familyId,
    childId: child.id,
    childName: child.name,
    occurredAt,
    amountMl,
    burped: input.burped ?? null,
    memo: clampMemo(input.memo),
    formulaCanId: can?.id ?? null,
    estimatedPowderUsedG: feedingPowder(can, amountMl),
    createdAt,
    updatedAt: createdAt,
  };
  await store.put(item, "attribute_not_exists(pk) AND attribute_not_exists(sk)");
  return eventResponse(item);
}

async function recordDiaper(event, input = bodyOf(event)) {
  const child = await childForEvent(event, input.childId);
  if (!["PEE", "POOP", "BOTH"].includes(input.diaperType)) throw problem(400, "diaperType is invalid");
  const diaperType = input.diaperType === "POOP" ? "BOTH" : input.diaperType;
  const id = uuid();
  const createdAt = nowIso();
  const occurredAt = input.occurredAt ? requireInstant(input.occurredAt, "occurredAt") : createdAt;
  const item = {
    pk: `FAMILY#${child.familyId}`,
    sk: eventKey(occurredAt, id),
    entity: "EVENT",
    eventType: "DIAPER",
    id,
    familyId: child.familyId,
    childId: child.id,
    childName: child.name,
    occurredAt,
    diaperType,
    memo: clampMemo(input.memo),
    createdAt,
    updatedAt: createdAt,
  };
  await store.put(item, "attribute_not_exists(pk) AND attribute_not_exists(sk)");
  return eventResponse(item);
}

async function recordVomit(event, input = bodyOf(event)) {
  const child = await childForEvent(event, input.childId);
  const id = uuid();
  const createdAt = nowIso();
  const occurredAt = input.occurredAt ? requireInstant(input.occurredAt, "occurredAt") : createdAt;
  const item = {
    pk: `FAMILY#${child.familyId}`,
    sk: eventKey(occurredAt, id),
    entity: "EVENT",
    eventType: "VOMIT",
    id,
    familyId: child.familyId,
    childId: child.id,
    childName: child.name,
    occurredAt,
    memo: clampMemo(input.memo),
    createdAt,
    updatedAt: createdAt,
  };
  await store.put(item, "attribute_not_exists(pk) AND attribute_not_exists(sk)");
  return eventResponse(item);
}

async function startSleep(event, input = bodyOf(event)) {
  const child = await childForEvent(event, input.childId);
  const id = uuid();
  const createdAt = nowIso();
  const occurredAt = input.startedAt ? requireInstant(input.startedAt, "startedAt") : createdAt;
  const endedAt = input.endedAt ? requireInstant(input.endedAt, "endedAt") : null;
  if (endedAt && endedAt <= occurredAt) throw problem(400, "Sleep end must be after its start");
  const item = {
    pk: `FAMILY#${child.familyId}`,
    sk: eventKey(occurredAt, id),
    entity: "EVENT",
    eventType: "SLEEP",
    id,
    familyId: child.familyId,
    childId: child.id,
    childName: child.name,
    occurredAt,
    startedAt: occurredAt,
    endedAt,
    memo: clampMemo(input.memo),
    createdAt,
    updatedAt: createdAt,
  };
  if (endedAt) {
    await store.put(item, "attribute_not_exists(pk) AND attribute_not_exists(sk)");
    return eventResponse(item);
  }
  try {
    await store.transact([
      { put: item, conditionExpression: "attribute_not_exists(pk) AND attribute_not_exists(sk)" },
      { put: { pk: `CHILD#${child.id}`, sk: "OPEN_SLEEP", entity: "OPEN_SLEEP", familyId: child.familyId, eventId: id, eventPk: item.pk, eventSk: item.sk }, conditionExpression: "attribute_not_exists(pk) AND attribute_not_exists(sk)" },
      { put: { pk: `SLEEP#${id}`, sk: "META", entity: "SLEEP_LOOKUP", familyId: child.familyId, childId: child.id, eventPk: item.pk, eventSk: item.sk }, conditionExpression: "attribute_not_exists(pk)" },
    ]);
  } catch (error) {
    if (error.name === "TransactionCanceledException") throw problem(409, `Child ${child.id} already has an open sleep event`);
    throw error;
  }
  return eventResponse(item);
}

async function endSleep(event, sleepId, input = bodyOf(event)) {
  requireUuid(sleepId, "sleepId");
  const lookup = await store.get(`SLEEP#${sleepId}`, "META");
  if (!lookup) throw problem(404, "Sleep event not found");
  await membership(event, lookup.familyId);
  const item = await store.get(lookup.eventPk, lookup.eventSk);
  if (!item) throw problem(404, "Sleep event not found");
  if (item.endedAt) throw problem(409, "Sleep event has already ended");
  const endedAt = input.endedAt ? requireInstant(input.endedAt, "endedAt") : nowIso();
  if (endedAt < item.startedAt) throw problem(409, "Sleep end cannot be before its start");
  try {
    await store.transact([
      { update: {
        Key: { pk: lookup.eventPk, sk: lookup.eventSk },
        UpdateExpression: "SET endedAt = :endedAt, updatedAt = :endedAt",
        ExpressionAttributeValues: { ":endedAt": endedAt, ":empty": null },
        ConditionExpression: "endedAt = :empty",
      } },
      { delete: { Key: { pk: `CHILD#${lookup.childId}`, sk: "OPEN_SLEEP" }, ConditionExpression: "eventId = :eventId", ExpressionAttributeValues: { ":eventId": sleepId } } },
    ]);
  } catch (error) {
    if (error.name === "TransactionCanceledException") throw problem(409, "Sleep event has already ended");
    throw error;
  }
  return eventResponse({ ...item, endedAt, updatedAt: endedAt });
}

function eventResponse(item) {
  if (item.eventType === "FEEDING") return {
    id: item.id, childId: item.childId, occurredAt: item.occurredAt, amountMl: item.amountMl,
    burped: item.burped ?? null, memo: item.memo ?? null, createdAt: item.createdAt,
  };
  if (item.eventType === "DIAPER") return {
    id: item.id, childId: item.childId, occurredAt: item.occurredAt, diaperType: item.diaperType,
    memo: item.memo ?? null, createdAt: item.createdAt,
  };
  if (item.eventType === "VOMIT") return {
    id: item.id, childId: item.childId, occurredAt: item.occurredAt,
    memo: item.memo ?? null, createdAt: item.createdAt,
  };
  return {
    id: item.id, childId: item.childId, startedAt: item.startedAt, endedAt: item.endedAt ?? null,
    memo: item.memo ?? null, createdAt: item.createdAt,
  };
}

function timelineEvent(item) {
  return {
    id: item.id,
    childId: item.childId,
    childName: item.childName,
    eventType: item.eventType,
    occurredAt: item.occurredAt,
    startedAt: item.eventType === "SLEEP" ? item.startedAt : null,
    endedAt: item.eventType === "SLEEP" ? item.endedAt ?? null : null,
    amountMl: item.eventType === "FEEDING" ? item.amountMl : null,
    diaperType: item.eventType === "DIAPER" ? item.diaperType : null,
    memo: item.memo ?? null,
    burped: item.eventType === "FEEDING" ? item.burped ?? null : null,
  };
}

async function familyEvents(event, familyId, from, to) {
  await membership(event, familyId);
  from = requireInstant(from, "from");
  to = requireInstant(to, "to");
  if (new Date(to) <= new Date(from)) throw problem(400, "Invalid event range");
  const maxDays = (new Date(to) - new Date(from)) / 86_400_000;
  if (maxDays > 31) throw problem(400, "Event range cannot exceed 31 days");
  // Include a sleep that began before `from` but still overlaps the requested window.
  // A family is intentionally the bounded aggregate for this four-user pilot.
  const items = await store.query(`FAMILY#${familyId}`, { prefix: "EVENT#", scanForward: false });
  return items.filter((item) => item.entity === "EVENT" && (item.occurredAt < to || (item.eventType === "SLEEP" && (item.endedAt == null || item.endedAt > from))));
}

async function findFamilyEvent(event, familyId, eventId) {
  await membership(event, familyId);
  requireUuid(eventId, "eventId");
  const items = await store.query(`FAMILY#${familyId}`, { prefix: "EVENT#", scanForward: false });
  const item = items.find((candidate) => candidate.entity === "EVENT" && candidate.id === eventId);
  if (!item) throw problem(404, "Care event not found");
  return item;
}

async function updateFamilyEvent(event, familyId, eventId) {
  const item = await findFamilyEvent(event, familyId, eventId);
  const input = bodyOf(event);
  const updatedAt = nowIso();
  let updated;

  if (item.eventType === "FEEDING") {
    const amountMl = input.amountMl === undefined ? item.amountMl : requireNumber(input.amountMl, "amountMl", 1, 2000);
    const occurredAt = input.occurredAt ? requireInstant(input.occurredAt, "occurredAt") : item.occurredAt;
    if (input.burped !== undefined && input.burped !== null && typeof input.burped !== "boolean") throw problem(400, "burped is invalid");
    updated = {
      ...item,
      occurredAt,
      amountMl,
      burped: input.burped === undefined ? item.burped ?? null : input.burped,
      memo: input.memo === undefined ? item.memo ?? null : clampMemo(input.memo),
      estimatedPowderUsedG: typeof item.estimatedPowderUsedG === "number" && item.amountMl > 0
        ? Math.round(item.estimatedPowderUsedG * amountMl / item.amountMl * 1000) / 1000
        : item.estimatedPowderUsedG ?? null,
      updatedAt,
    };
  } else if (item.eventType === "DIAPER") {
    const diaperType = input.diaperType ?? item.diaperType;
    if (!["PEE", "POOP", "BOTH"].includes(diaperType)) throw problem(400, "diaperType is invalid");
    updated = {
      ...item,
      occurredAt: input.occurredAt ? requireInstant(input.occurredAt, "occurredAt") : item.occurredAt,
      diaperType,
      memo: input.memo === undefined ? item.memo ?? null : clampMemo(input.memo),
      updatedAt,
    };
  } else if (item.eventType === "VOMIT") {
    updated = {
      ...item,
      occurredAt: input.occurredAt ? requireInstant(input.occurredAt, "occurredAt") : item.occurredAt,
      memo: input.memo === undefined ? item.memo ?? null : clampMemo(input.memo),
      updatedAt,
    };
  } else {
    const startedAt = input.startedAt ? requireInstant(input.startedAt, "startedAt") : item.startedAt;
    const endedAt = Object.hasOwn(input, "endedAt")
      ? input.endedAt === null ? null : requireInstant(input.endedAt, "endedAt")
      : item.endedAt ?? null;
    if (endedAt && endedAt <= startedAt) throw problem(400, "Sleep end must be after its start");
    updated = {
      ...item,
      occurredAt: startedAt,
      startedAt,
      endedAt,
      memo: input.memo === undefined ? item.memo ?? null : clampMemo(input.memo),
      updatedAt,
    };
  }

  const updatedSk = eventKey(updated.occurredAt, updated.id);
  updated.sk = updatedSk;
  const actions = [{ put: updated }];
  if (updatedSk !== item.sk) actions.push({ delete: { Key: { pk: item.pk, sk: item.sk } } });

  if (item.eventType === "SLEEP") {
    const lookup = await store.get(`SLEEP#${item.id}`, "META");
    if (lookup) actions.push({ put: { ...lookup, eventPk: item.pk, eventSk: updatedSk } });
    else if (!updated.endedAt) actions.push({ put: {
      pk: `SLEEP#${item.id}`, sk: "META", entity: "SLEEP_LOOKUP", familyId, childId: item.childId, eventPk: item.pk, eventSk: updatedSk,
    }, conditionExpression: "attribute_not_exists(pk)" });
    if (updated.endedAt) {
      if (!item.endedAt) actions.push({ delete: { Key: { pk: `CHILD#${item.childId}`, sk: "OPEN_SLEEP" }, ConditionExpression: "eventId = :eventId", ExpressionAttributeValues: { ":eventId": item.id } } });
    } else {
      actions.push({ put: { pk: `CHILD#${item.childId}`, sk: "OPEN_SLEEP", entity: "OPEN_SLEEP", familyId, eventId: item.id, eventPk: item.pk, eventSk: updatedSk } });
    }
  }

  await store.transact(actions);
  return timelineEvent(updated);
}

async function deleteFamilyEvent(event, familyId, eventId) {
  const item = await findFamilyEvent(event, familyId, eventId);
  const actions = [{ delete: { Key: { pk: item.pk, sk: item.sk } } }];
  if (item.eventType === "SLEEP") {
    const lookup = await store.get(`SLEEP#${item.id}`, "META");
    if (lookup) actions.push({ delete: { Key: { pk: lookup.pk, sk: lookup.sk } } });
    if (!item.endedAt) actions.push({ delete: { Key: { pk: `CHILD#${item.childId}`, sk: "OPEN_SLEEP" }, ConditionExpression: "eventId = :eventId", ExpressionAttributeValues: { ":eventId": item.id } } });
  }
  await store.transact(actions);
}

async function timeline(event, familyId) {
  const query = event.queryStringParameters ?? {};
  const from = requireInstant(query.from, "from");
  const to = requireInstant(query.to, "to");
  let items = await familyEvents(event, familyId, from, to);
  if (query.childId) items = items.filter((item) => item.childId === query.childId);
  const requestedTypes = event.multiValueQueryStringParameters?.types ?? (query.types ? [query.types] : []);
  if (requestedTypes.length) items = items.filter((item) => requestedTypes.includes(item.eventType));
  return { familyId, from, to, events: items.map(timelineEvent) };
}

async function allEvents(event, familyId) {
  await membership(event, familyId);
  return store.query(`FAMILY#${familyId}`, { prefix: "EVENT#" });
}

function latest(items, predicate) {
  return items.filter(predicate).sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))[0] ?? null;
}

async function dashboard(event, familyId) {
  const { children } = await familyAndChildren(event, familyId);
  const generatedAt = nowIso();
  const date = seoulDate(new Date(generatedAt));
  const { from } = seoulDayBounds(date);
  const items = (await allEvents(event, familyId)).filter((item) => item.occurredAt <= generatedAt);
  const today = items.filter((item) => item.occurredAt >= from);
  return {
    familyId, date, zoneId: "Asia/Seoul", generatedAt,
    children: children.map((child) => {
      const childAll = items.filter((item) => item.childId === child.id);
      const childToday = today.filter((item) => item.childId === child.id);
      const lastFeeding = latest(childAll, (item) => item.eventType === "FEEDING");
      const lastPee = latest(childAll, (item) => item.eventType === "DIAPER" && ["PEE", "BOTH"].includes(item.diaperType));
      const lastPoop = latest(childAll, (item) => item.eventType === "DIAPER" && ["POOP", "BOTH"].includes(item.diaperType));
      const openSleep = latest(childAll, (item) => item.eventType === "SLEEP" && !item.endedAt);
      const endedSleep = latest(childAll, (item) => item.eventType === "SLEEP" && item.endedAt);
      return {
        childId: child.id, name: child.name, nickname: child.nickname ?? null, birthOrder: child.birthOrder,
        feedingTotalMl: childToday.filter((item) => item.eventType === "FEEDING").reduce((sum, item) => sum + item.amountMl, 0),
        feedingCount: childToday.filter((item) => item.eventType === "FEEDING").length,
        peeCount: childToday.filter((item) => item.eventType === "DIAPER" && ["PEE", "BOTH"].includes(item.diaperType)).length,
        poopCount: childToday.filter((item) => item.eventType === "DIAPER" && ["POOP", "BOTH"].includes(item.diaperType)).length,
        sleepMinutes: childAll.filter((item) => item.eventType === "SLEEP" && (item.endedAt ?? generatedAt) > from)
          .reduce((sum, item) => sum + minutesBetween(item.startedAt > from ? item.startedAt : from, item.endedAt ?? generatedAt), 0),
        currentState: {
          lastFeeding: lastFeeding ? { occurredAt: lastFeeding.occurredAt, amountMl: lastFeeding.amountMl } : null,
          sleep: openSleep
            ? { status: "SLEEPING", since: openSleep.startedAt, eventId: openSleep.id }
            : { status: "AWAKE", since: endedSleep?.endedAt ?? null, eventId: null },
          lastPeeAt: lastPee?.occurredAt ?? null,
          lastPoopAt: lastPoop?.occurredAt ?? null,
        },
      };
    }),
  };
}

function overlapMinutes(start, end, from, to) {
  const clippedStart = start > from ? start : from;
  const clippedEnd = end < to ? end : to;
  return clippedEnd > clippedStart ? minutesBetween(clippedStart, clippedEnd) : 0;
}

async function insights(event, familyId) {
  const days = Number(event.queryStringParameters?.days ?? 7);
  if (!Number.isInteger(days) || days < 1 || days > 30) throw problem(400, "days must be between 1 and 30");
  const { children } = await familyAndChildren(event, familyId);
  const generatedAt = nowIso();
  const toDate = seoulDate(new Date(generatedAt));
  const dates = Array.from({ length: days }, (_, index) => {
    const date = new Date(`${toDate}T00:00:00+09:00`);
    date.setUTCDate(date.getUTCDate() - (days - index - 1));
    return seoulDate(date);
  });
  const fromDate = dates[0];
  const rangeFrom = seoulDayBounds(fromDate).from;
  const events = (await allEvents(event, familyId)).filter((item) => (item.endedAt ?? item.occurredAt) >= rangeFrom && item.occurredAt <= generatedAt);
  return {
    familyId, from: fromDate, to: toDate, zoneId: "Asia/Seoul", generatedAt,
    children: children.map((child) => {
      const childEvents = events.filter((item) => item.childId === child.id);
      const feedings = childEvents.filter((item) => item.eventType === "FEEDING").sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
      const sleeps = childEvents.filter((item) => item.eventType === "SLEEP");
      const daily = dates.map((date) => {
        const bounds = seoulDayBounds(date);
        const dayEnd = bounds.to < generatedAt ? bounds.to : generatedAt;
        const records = childEvents.filter((item) => seoulDate(new Date(item.occurredAt)) === date);
        const dayFeedings = records.filter((item) => item.eventType === "FEEDING");
        const sleepMinutes = sleeps.reduce((sum, item) => sum + overlapMinutes(item.startedAt, item.endedAt ?? generatedAt, bounds.from, dayEnd), 0);
        const morningEnd = new Date(new Date(bounds.from).getTime() + 7 * 3_600_000).toISOString();
        const eveningStart = new Date(new Date(bounds.from).getTime() + 19 * 3_600_000).toISOString();
        const nightSleepMinutes = sleeps.reduce((sum, item) => sum
          + overlapMinutes(item.startedAt, item.endedAt ?? generatedAt, bounds.from, morningEnd < dayEnd ? morningEnd : dayEnd)
          + overlapMinutes(item.startedAt, item.endedAt ?? generatedAt, eveningStart, dayEnd), 0);
        const birthDays = child.birthDate ? Math.floor((new Date(`${date}T00:00:00Z`) - new Date(`${child.birthDate}T00:00:00Z`)) / 86_400_000) + 1 : null;
        return {
          date, ageDays: birthDays != null && birthDays > 0 ? birthDays : null,
          feedingTotalMl: dayFeedings.reduce((sum, item) => sum + item.amountMl, 0), feedingCount: dayFeedings.length,
          sleepMinutes, daySleepMinutes: Math.max(0, sleepMinutes - nightSleepMinutes), nightSleepMinutes: Math.min(sleepMinutes, nightSleepMinutes),
          peeCount: records.filter((item) => item.eventType === "DIAPER" && ["PEE", "BOTH"].includes(item.diaperType)).length,
          poopCount: records.filter((item) => item.eventType === "DIAPER" && ["POOP", "BOTH"].includes(item.diaperType)).length,
        };
      });
      const amounts = feedings.map((item) => item.amountMl);
      const intervals = feedings.slice(1).map((item, index) => (new Date(item.occurredAt) - new Date(feedings[index].occurredAt)) / 60_000);
      const completedSleepMinutes = sleeps.map((item) => overlapMinutes(item.startedAt, item.endedAt ?? generatedAt, rangeFrom, generatedAt));
      const average = (values) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
      return {
        childId: child.id, name: child.name, birthOrder: child.birthOrder,
        recordedDays: daily.filter((day) => day.feedingCount || day.sleepMinutes || day.peeCount || day.poopCount).length,
        averageDailyFeedingMl: daily.reduce((sum, day) => sum + day.feedingTotalMl, 0) / days,
        averageFeedingMl: average(amounts), minFeedingMl: amounts.length ? Math.min(...amounts) : null, maxFeedingMl: amounts.length ? Math.max(...amounts) : null,
        averageFeedingIntervalMinutes: average(intervals),
        averageDailySleepMinutes: daily.reduce((sum, day) => sum + day.sleepMinutes, 0) / days,
        averageDailyDaySleepMinutes: daily.reduce((sum, day) => sum + day.daySleepMinutes, 0) / days,
        averageDailyNightSleepMinutes: daily.reduce((sum, day) => sum + day.nightSleepMinutes, 0) / days,
        longestSleepMinutes: completedSleepMinutes.length ? Math.max(...completedSleepMinutes) : null,
        averageDailyPeeCount: daily.reduce((sum, day) => sum + day.peeCount, 0) / days,
        averageDailyPoopCount: daily.reduce((sum, day) => sum + day.poopCount, 0) / days,
        days: daily,
      };
    }),
  };
}

function koreanAmount(value) {
  if (/^\d{1,4}$/.test(value)) return Number(value);
  const nativeTens = { 스물: 20, 스무: 20, 서른: 30, 마흔: 40, 쉰: 50, 예순: 60, 일흔: 70, 여든: 80, 아흔: 90 };
  const nativeOnes = { 하나: 1, 한: 1, 둘: 2, 두: 2, 셋: 3, 세: 3, 넷: 4, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9 };
  if (value in nativeTens) return nativeTens[value];
  for (const [word, tens] of Object.entries(nativeTens)) {
    if (value.startsWith(word) && value.slice(word.length) in nativeOnes) return tens + nativeOnes[value.slice(word.length)];
  }
  if (value === "열") return 10;
  if (value.startsWith("열") && value.slice(1) in nativeOnes) return 10 + nativeOnes[value.slice(1)];
  if (value in nativeOnes) return nativeOnes[value];
  const digits = { 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };
  let rest = value;
  let total = 0;
  if (rest.includes("백")) {
    const [hundreds, tail] = rest.split("백");
    if (hundreds && !(hundreds in digits)) return null;
    total += (hundreds ? digits[hundreds] : 1) * 100;
    rest = tail;
  }
  if (rest.includes("십")) {
    const [tens, tail] = rest.split("십");
    if (tens && !(tens in digits)) return null;
    total += (tens ? digits[tens] : 1) * 10;
    rest = tail;
  }
  if (rest) {
    if (!(rest in digits)) return null;
    total += digits[rest];
  }
  return total || null;
}

function parseVoice(text, children) {
  const normalized = requireString(text, "text", 500).replace(/[,.!?。]/g, " ").trim();
  const aliases = new Map([["첫째", 1], ["둘째", 2]]);
  for (const child of children) {
    for (const label of [child.name, child.nickname]) {
      if (typeof label !== "string" || !label.trim()) continue;
      const key = label.trim();
      if (aliases.has(key) && aliases.get(key) !== child.birthOrder) throw problem(400, "아이 이름이 겹쳐요. 첫째 또는 둘째라고 말해 주세요");
      aliases.set(key, child.birthOrder);
    }
  }
  const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(["둘\\s*다", ...[...aliases.keys()].sort((a, b) => b.length - a.length).map(escape)].join("|"), "g");
  const matches = [...normalized.matchAll(pattern)];
  if (!matches.length || matches[0].index !== 0) throw problem(400, "아이와 기록 내용을 확인해 주세요. 예: 첫째 분유 120, 둘째 응가");
  const byOrder = new Map(children.map((child) => [child.birthOrder, child.id]));
  return matches.flatMap((match, index) => {
    const key = match[0].replace(/\s/g, "");
    const ids = key === "둘다" ? [byOrder.get(1), byOrder.get(2)] : [byOrder.get(aliases.get(key))];
    if (ids.some((id) => !id)) throw problem(400, "아이 정보를 확인해 주세요");
    const phrase = normalized.slice(match.index + match[0].length, matches[index + 1]?.index ?? normalized.length).trim().replace(/^(는|가|도)\s*/, "");
    const feedingPhrase = phrase.replace(/(ml|밀리리터|밀리|미리)(?=\s|$)/gi, "");
    const feeding = feedingPhrase.match(/^(?:(?:분유|분뇨|수유)(?:를|로)?\s*)?([\d가-힣]+)\s*(?:먹었어|먹었고|먹고|먹음|먹었어요|먹었다)?$/i);
    const amountMl = feeding ? koreanAmount(feeding[1]) : null;
    let type;
    if (amountMl !== null) type = "FEEDING";
    else if (/^(응가|대변)(\s*(했어|했어요|했음|했고))?$/.test(phrase)) type = "POOP";
    else if (/^(소변|쉬)(\s*(했어|했어요|했음|했고))?$/.test(phrase)) type = "PEE";
    else if (/^(토했어|토했어요|게웠어|구토)(\s*(했어|했어요|했음|했고))?$/.test(phrase)) type = "VOMIT";
    else if (["잠들었어", "잠들었어요", "잠들었고", "수면 시작"].includes(phrase)) type = "SLEEP_START";
    else if (["일어났어", "일어났어요", "깼어", "수면 종료"].includes(phrase)) type = "SLEEP_END";
    else throw problem(400, "아이와 기록 내용을 확인해 주세요. 예: 첫째 분유 120, 둘째 응가");
    if (amountMl != null) requireNumber(amountMl, "amountMl", 1, 2000);
    return ids.map((childId) => ({ childId, type, amountMl }));
  });
}

async function careBatch(event, familyId) {
  await membership(event, familyId);
  const input = bodyOf(event);
  const requestId = requireUuid(input.requestId, "requestId");
  if (!Array.isArray(input.events) || input.events.length < 1 || input.events.length > 16) throw problem(400, "events must contain between 1 and 16 items");
  const hash = createHash("sha256").update(JSON.stringify(input.events)).digest("hex");
  const requestKey = { pk: `FAMILY#${familyId}`, sk: `REQUEST#${requestId}` };
  const existing = await store.get(requestKey.pk, requestKey.sk);
  if (existing) {
    if (existing.hash !== hash) throw problem(409, "Request ID already used");
    return { requestId, saved: true };
  }
  const actions = [];
  const sleepChildren = new Set();
  const createdAt = nowIso();
  for (const candidate of input.events) {
    const child = await childForEvent(event, candidate.childId);
    if (child.familyId !== familyId) throw problem(400, "Child is not in this family");
    if (candidate.type === "FEEDING") {
      const amountMl = requireNumber(candidate.amountMl, "amountMl", 1, 2000);
      const can = await activeFormula(familyId);
      const id = uuid();
      const item = {
        pk: `FAMILY#${familyId}`, sk: eventKey(createdAt, id), entity: "EVENT", eventType: "FEEDING",
        id, familyId, childId: child.id, childName: child.name, occurredAt: createdAt, amountMl,
        burped: candidate.burped ?? null, memo: clampMemo(candidate.memo), formulaCanId: can?.id ?? null,
        estimatedPowderUsedG: feedingPowder(can, amountMl), createdAt, updatedAt: createdAt,
      };
      actions.push({ put: item, conditionExpression: "attribute_not_exists(pk) AND attribute_not_exists(sk)" });
    } else if (["PEE", "POOP"].includes(candidate.type)) {
      const id = uuid();
      actions.push({ put: {
        pk: `FAMILY#${familyId}`, sk: eventKey(createdAt, id), entity: "EVENT", eventType: "DIAPER",
        id, familyId, childId: child.id, childName: child.name, occurredAt: createdAt,
        diaperType: candidate.type === "POOP" ? "BOTH" : candidate.type, memo: clampMemo(candidate.memo), createdAt, updatedAt: createdAt,
      }, conditionExpression: "attribute_not_exists(pk) AND attribute_not_exists(sk)" });
    } else if (candidate.type === "VOMIT") {
      const id = uuid();
      actions.push({ put: {
        pk: `FAMILY#${familyId}`, sk: eventKey(createdAt, id), entity: "EVENT", eventType: "VOMIT",
        id, familyId, childId: child.id, childName: child.name, occurredAt: createdAt,
        memo: clampMemo(candidate.memo), createdAt, updatedAt: createdAt,
      }, conditionExpression: "attribute_not_exists(pk) AND attribute_not_exists(sk)" });
    } else if (candidate.type === "SLEEP_START") {
      if (sleepChildren.has(child.id)) throw problem(400, "A batch can contain only one sleep change per child");
      sleepChildren.add(child.id);
      const id = uuid();
      const item = {
        pk: `FAMILY#${familyId}`, sk: eventKey(createdAt, id), entity: "EVENT", eventType: "SLEEP",
        id, familyId, childId: child.id, childName: child.name, occurredAt: createdAt, startedAt: createdAt,
        endedAt: null, memo: clampMemo(candidate.memo), createdAt, updatedAt: createdAt,
      };
      actions.push(
        { put: item, conditionExpression: "attribute_not_exists(pk) AND attribute_not_exists(sk)" },
        { put: { pk: `CHILD#${child.id}`, sk: "OPEN_SLEEP", entity: "OPEN_SLEEP", familyId, eventId: id, eventPk: item.pk, eventSk: item.sk }, conditionExpression: "attribute_not_exists(pk) AND attribute_not_exists(sk)" },
        { put: { pk: `SLEEP#${id}`, sk: "META", entity: "SLEEP_LOOKUP", familyId, childId: child.id, eventPk: item.pk, eventSk: item.sk }, conditionExpression: "attribute_not_exists(pk)" },
      );
    } else if (candidate.type === "SLEEP_END") {
      if (sleepChildren.has(child.id)) throw problem(400, "A batch can contain only one sleep change per child");
      sleepChildren.add(child.id);
      const open = await store.get(`CHILD#${candidate.childId}`, "OPEN_SLEEP");
      if (!open) throw problem(409, "종료할 수면 기록이 없습니다");
      actions.push(
        { update: {
          Key: { pk: open.eventPk, sk: open.eventSk },
          UpdateExpression: "SET endedAt = :endedAt, updatedAt = :endedAt",
          ExpressionAttributeValues: { ":endedAt": createdAt, ":empty": null },
          ConditionExpression: "endedAt = :empty",
        } },
        { delete: {
          Key: { pk: `CHILD#${candidate.childId}`, sk: "OPEN_SLEEP" },
          ConditionExpression: "eventId = :eventId",
          ExpressionAttributeValues: { ":eventId": open.eventId },
        } },
      );
    } else throw problem(400, "Unknown care event type");
  }
  actions.push({
    put: { ...requestKey, entity: "REQUEST", hash, createdAt, expiresAtEpoch: Math.floor(Date.now() / 1000) + 2_592_000 },
    conditionExpression: "attribute_not_exists(pk) AND attribute_not_exists(sk)",
  });
  try {
    await store.transact(actions);
  } catch (error) {
    if (error.name !== "TransactionCanceledException") throw error;
    const winner = await store.get(requestKey.pk, requestKey.sk);
    if (winner?.hash === hash) return { requestId, saved: true };
    throw problem(409, "기록 상태가 변경되었습니다. 새로고침 후 다시 시도해 주세요");
  }
  return { requestId, saved: true };
}

async function formulaInventory(event, familyId) {
  await membership(event, familyId);
  const can = await activeFormula(familyId);
  if (!can) return { activeCan: null };
  const events = await allEvents(event, familyId);
  const feedings = events.filter((item) => item.eventType === "FEEDING" && item.formulaCanId === can.id);
  const adjustments = await store.query(`FAMILY#${familyId}`, { prefix: `FORMULA_ADJUST#${can.id}#` });
  const used = feedings.reduce((sum, item) => sum + (item.estimatedPowderUsedG ?? 0), 0);
  const adjusted = adjustments.reduce((sum, item) => sum + item.deltaG, 0);
  const today = seoulDate();
  return { activeCan: {
    id: can.id, product: can.product, startedAt: can.startedAt, startingWeightG: can.startingWeightG,
    estimatedUsedG: Math.round(used * 10) / 10,
    estimatedRemainingG: Math.round((can.startingWeightG - used + adjusted) * 10) / 10,
    todayEstimatedUsedG: Math.round(feedings.filter((item) => seoulDate(new Date(item.occurredAt)) === today).reduce((sum, item) => sum + (item.estimatedPowderUsedG ?? 0), 0) * 10) / 10,
  } };
}

async function createFormulaProduct(event, familyId) {
  await membership(event, familyId);
  const input = bodyOf(event);
  const product = {
    id: uuid(), name: requireString(input.name, "name"),
    canWeightG: requireNumber(input.canWeightG, "canWeightG", 1, 10000),
    scoopWeightG: requireNumber(input.scoopWeightG, "scoopWeightG", 0.001, 1000),
    waterMlPerScoop: requireNumber(input.waterMlPerScoop, "waterMlPerScoop", 1, 1000),
  };
  await store.put({ pk: `FAMILY#${familyId}`, sk: `FORMULA_PRODUCT#${product.id}`, entity: "FORMULA_PRODUCT", ...product, createdAt: nowIso() }, "attribute_not_exists(pk) AND attribute_not_exists(sk)");
  return product;
}

async function openFormulaCan(event, familyId) {
  await membership(event, familyId);
  const input = bodyOf(event);
  const product = await store.get(`FAMILY#${familyId}`, `FORMULA_PRODUCT#${requireUuid(input.productId, "productId")}`);
  if (!product) throw problem(404, "Formula product not found");
  const startedAt = nowIso();
  const can = {
    pk: `FAMILY#${familyId}`, sk: "FORMULA#ACTIVE", entity: "FORMULA_CAN", id: uuid(),
    product: { id: product.id, name: product.name, canWeightG: product.canWeightG, scoopWeightG: product.scoopWeightG, waterMlPerScoop: product.waterMlPerScoop },
    startedAt, startingWeightG: input.startingWeightG ?? product.canWeightG,
  };
  if (can.startingWeightG > product.canWeightG) throw problem(409, "Starting weight cannot exceed can weight");
  await store.put(can);
  return (await formulaInventory(event, familyId)).activeCan;
}

async function adjustFormula(event, familyId, canId) {
  const inventory = await formulaInventory(event, familyId);
  if (!inventory.activeCan || inventory.activeCan.id !== canId) throw problem(404, "Active formula can not found");
  const input = bodyOf(event);
  const target = requireNumber(input.targetRemainingG, "targetRemainingG", 0, 10000);
  const deltaG = target - inventory.activeCan.estimatedRemainingG;
  await store.put({ pk: `FAMILY#${familyId}`, sk: `FORMULA_ADJUST#${canId}#${nowIso()}#${uuid()}`, entity: "FORMULA_ADJUSTMENT", canId, deltaG, reason: requireString(input.reason, "reason", 200), createdAt: nowIso() });
  return (await formulaInventory(event, familyId)).activeCan;
}

async function healthRecord(event, familyId, type) {
  await membership(event, familyId);
  const input = bodyOf(event);
  const child = await childForEvent(event, input.childId);
  if (child.familyId !== familyId) throw problem(404, "Child not found in family");
  const occurredAt = input.occurredAt ? requireInstant(input.occurredAt, "occurredAt") : nowIso();
  const id = uuid();
  const item = {
    pk: `FAMILY#${familyId}`, sk: `HEALTH#${occurredAt}#${id}`, entity: "HEALTH", id, familyId,
    childId: child.id, childName: child.name, type, occurredAt, memo: clampMemo(input.memo), createdAt: nowIso(),
  };
  if (type === "TEMPERATURE") Object.assign(item, { temperatureC: requireNumber(input.temperatureC, "temperatureC", 30, 45), site: requireString(input.site, "site", 20) });
  if (type === "MEDICATION") Object.assign(item, { name: requireString(input.name, "name"), dose: requireNumber(input.dose, "dose", 0.001, 100000), doseUnit: requireString(input.doseUnit, "doseUnit", 20) });
  if (type === "SYMPTOM") Object.assign(item, { category: requireString(input.category, "category") });
  await store.put(item, "attribute_not_exists(pk) AND attribute_not_exists(sk)");
  return healthResponse(item);
}

function healthResponse(item) {
  return {
    id: item.id, childId: item.childId, childName: item.childName, type: item.type, occurredAt: item.occurredAt,
    temperatureC: item.temperatureC ?? null, site: item.site ?? null, name: item.name ?? null, dose: item.dose ?? null,
    doseUnit: item.doseUnit ?? null, category: item.category ?? null, memo: item.memo ?? null,
  };
}

async function healthHistory(event, familyId) {
  await membership(event, familyId);
  const query = event.queryStringParameters ?? {};
  const from = requireInstant(query.from, "from");
  const to = requireInstant(query.to, "to");
  if (to <= from || new Date(to) - new Date(from) > 366 * 86_400_000) throw problem(400, "Health record range is invalid");
  const items = await store.query(`FAMILY#${familyId}`, { from: `HEALTH#${from}`, to: `HEALTH#${to}\uffff`, scanForward: false });
  return { familyId, from, to, records: items.filter((item) => !query.childId || item.childId === query.childId).map(healthResponse) };
}

async function growth(event, familyId) {
  await membership(event, familyId);
  const input = bodyOf(event);
  const child = await childForEvent(event, input.childId);
  if (child.familyId !== familyId) throw problem(404, "Child not found in family");
  if (input.weightKg == null && input.heightCm == null && input.headCircumferenceCm == null) throw problem(400, "At least one growth measurement is required");
  const id = uuid();
  const item = {
    pk: `FAMILY#${familyId}`, sk: `GROWTH#${child.id}#${input.measuredOn}#${id}`, entity: "GROWTH", id,
    familyId, childId: child.id, childName: child.name, birthDate: child.birthDate, measuredOn: requireDate(input.measuredOn, "measuredOn"),
    weightKg: input.weightKg ?? null, heightCm: input.heightCm ?? null, headCircumferenceCm: input.headCircumferenceCm ?? null, createdAt: nowIso(),
  };
  await store.put(item, "attribute_not_exists(pk) AND attribute_not_exists(sk)");
  return growthResponse(item);
}

function growthResponse(item) {
  const ageDays = item.birthDate ? Math.floor((new Date(`${item.measuredOn}T00:00:00Z`) - new Date(`${item.birthDate}T00:00:00Z`)) / 86_400_000) + 1 : null;
  return { id: item.id, childId: item.childId, childName: item.childName, measuredOn: item.measuredOn, ageDays, weightKg: item.weightKg, heightCm: item.heightCm, headCircumferenceCm: item.headCircumferenceCm };
}

async function growthHistory(event, familyId) {
  await membership(event, familyId);
  const childId = requireUuid(event.queryStringParameters?.childId, "childId");
  const items = await store.query(`FAMILY#${familyId}`, { prefix: `GROWTH#${childId}#`, scanForward: false });
  return { familyId, childId, measurements: items.map(growthResponse) };
}

async function createInvite(event, familyId) {
  await membership(event, familyId, "OWNER");
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const expiresAtEpoch = Math.floor(Date.now() / 1000) + 86_400;
  await store.put({ pk: `INVITE#${tokenHash}`, sk: "META", entity: "INVITE", familyId, tokenHash, expiresAtEpoch, usedBy: null }, "attribute_not_exists(pk)");
  return { token };
}

async function cameraSession(event, familyId, action, sessionId) {
  const member = await membership(event, familyId);
  const subject = subjectOf(event);
  const userId = member.userId ?? subject;
  const query = event.queryStringParameters ?? {};
  if (action === "POST" && !sessionId) {
    const body = bodyOf(event);
    const deviceName = requireString(body.deviceName ?? "BabyLog 카메라", "deviceName", 40);
    const id = uuid();
    const code = randomBytes(4).toString("hex").toUpperCase();
    const expiresAtEpoch = Math.floor(Date.now() / 1000) + 86_400;
    const item = { pk: `CAMERA#${id}`, sk: "META", entity: "CAMERA_SESSION", id, familyId, ownerUserId: userId, ownerSubject: subject, deviceName, codeHash: createHash("sha256").update(code).digest("hex"), status: "WAITING", createdAt: nowIso(), expiresAtEpoch };
    await store.put(item, "attribute_not_exists(pk)");
    await store.put({ pk: `FAMILY#${familyId}`, sk: `CAMERA_CODE#${code}`, entity: "CAMERA_CODE", codeHash: item.codeHash, sessionId: id, familyId, expiresAtEpoch });
    await notifyFamily(familyId, "BabyLog", "📹 가족 홈캠이 시작됐어요.", { exceptSubject: subject }).catch((error) => console.error("Camera notification failed", error));
    return { sessionId: id, code, expiresAtEpoch };
  }
  if (action === "GET" && !sessionId) {
    const codeEntries = await store.query(`FAMILY#${familyId}`, { prefix: "CAMERA_CODE#" });
    const now = Math.floor(Date.now() / 1000);
    const cameras = await Promise.all(codeEntries.map(async entry => {
      const camera = await store.get(`CAMERA#${entry.sessionId}`, "META");
      if (!camera || camera.status === "ENDED" || camera.expiresAtEpoch < now) return null;
      const viewers = await store.query(`CAMERA#${camera.id}`, { prefix: "VIEWER#" });
      return { sessionId: camera.id, deviceName: camera.deviceName, createdAt: camera.createdAt, viewerCount: viewers.filter(viewer => viewer.status === "CONNECTED").length };
    }));
    return { cameras: cameras.filter(Boolean).sort((a, b) => a.createdAt.localeCompare(b.createdAt)) };
  }
  if (action === "POST" && sessionId === "join") {
    const body = bodyOf(event);
    let camera;
    if (body.sessionId) {
      const selectedSessionId = requireUuid(body.sessionId, "sessionId");
      camera = await store.get(`CAMERA#${selectedSessionId}`, "META");
    } else {
      const code = requireString(body.code, "code", 8).toUpperCase();
      const codeHash = createHash("sha256").update(code).digest("hex");
      const sessions = await store.query(`FAMILY#${familyId}`, { prefix: "CAMERA_CODE#" });
      const entry = sessions.find(item => item.codeHash === codeHash);
      if (entry && entry.expiresAtEpoch >= Math.floor(Date.now() / 1000)) camera = await store.get(`CAMERA#${entry.sessionId}`, "META");
    }
    if (!camera || camera.familyId !== familyId || camera.expiresAtEpoch < Math.floor(Date.now() / 1000) || camera.status === "ENDED") throw problem(404, "카메라가 종료됐거나 연결 코드를 찾지 못했어요.");
    const viewerId = uuid();
    await store.put({ pk: `CAMERA#${camera.id}`, sk: `VIEWER#${viewerId}`, entity: "CAMERA_VIEWER", viewerId, familyId, userId, status: "CONNECTED", createdAt: nowIso(), expiresAtEpoch: camera.expiresAtEpoch }, "attribute_not_exists(pk)");
    return { sessionId: camera.id, viewerId, role: "VIEWER", status: camera.status };
  }
  const camera = await store.get(`CAMERA#${sessionId}`, "META");
  if (!camera || camera.familyId !== familyId || camera.expiresAtEpoch < Math.floor(Date.now() / 1000)) throw problem(404, "카메라 세션을 찾지 못했어요.");
  const body = action === "POST" ? bodyOf(event) : {};
  const side = action === "POST" ? body.side : query.side;
  const viewerId = action === "POST" ? body.viewerId : query.viewerId;
  const viewer = viewerId ? await store.get(`CAMERA#${sessionId}`, `VIEWER#${viewerId}`) : null;
  if (action === "DELETE") {
    if (side === "VIEWER" && viewer && viewer.userId === userId && viewer.status === "CONNECTED") {
      viewer.status = "ENDED";
      viewer.endedAt = nowIso();
      await store.put(viewer);
      return { ended: true, sessionEnded: false };
    }
    if (camera.ownerUserId !== userId) throw problem(403, "카메라를 종료할 권한이 없어요.");
    camera.status = "ENDED";
    camera.endedAt = nowIso();
    await store.put(camera);
    return { ended: true, sessionEnded: true };
  }
  if (action === "GET") {
    // Use a composite cursor so multiple ICE candidates created in one
    // millisecond are not accidentally skipped by the next poll.
    const after = query.after ?? "";
    const participantId = query.participantId ?? "";
    if (side === "CAMERA" && camera.ownerUserId !== userId) throw problem(403, "카메라를 관리할 권한이 없어요.");
    if (side === "VIEWER" && (!viewer || viewer.userId !== userId || viewer.status !== "CONNECTED")) throw problem(403, "카메라 시청 연결이 종료됐어요.");
    if (!["CAMERA", "VIEWER"].includes(side)) throw problem(400, "시청 기기 연결을 확인해 주세요.");
    const viewers = side === "CAMERA" ? await store.query(`CAMERA#${sessionId}`, { prefix: "VIEWER#" }) : [];
    const activeViewerIds = new Set(viewers.filter(item => item.status === "CONNECTED").map(item => item.viewerId));
    if (camera.status === "ENDED") return { status: camera.status, viewers: [], messages: [] };
    const messages = await store.query(`CAMERA#${sessionId}`, { prefix: "SIGNAL#" });
    const incoming = side === "CAMERA"
      ? messages.filter(item => item.fromSide === "VIEWER" && activeViewerIds.has(item.viewerId))
      : messages.filter(item => item.fromSide === "CAMERA" && item.viewerId === viewerId);
    return { status: camera.status, viewers: side === "CAMERA" ? [...activeViewerIds] : undefined, messages: incoming.filter(item => `${item.createdAtMs}#${item.sequence}` > after && (!participantId || item.fromParticipantId !== participantId)).map(({ sequence, fromUserId, fromParticipantId, viewerId: signalViewerId, signalType, payload, createdAtMs }) => ({ sequence, fromUserId, fromParticipantId, viewerId: signalViewerId, cursor: `${createdAtMs}#${sequence}`, signalType, payload, createdAtMs })) };
  }
  if (action === "POST") {
    if (!["CAMERA", "VIEWER"].includes(side) || !viewer || viewer.status !== "CONNECTED") throw problem(409, "시청 기기 연결을 다시 시작해 주세요.");
    if ((side === "CAMERA" && camera.ownerUserId !== userId) || (side === "VIEWER" && viewer.userId !== userId)) throw problem(403, "이 카메라 연결에 신호를 보낼 권한이 없어요.");
    const participantId = requireString(body.participantId, "participantId", 80);
    if (!["offer", "answer", "candidate"].includes(body.signalType)) throw problem(400, "Invalid signal type");
    const payload = JSON.stringify(body.payload);
    if (payload.length > 12000) throw problem(413, "신호 데이터가 너무 큽니다.");
    const sequence = uuid();
    const createdAtMs = Date.now();
    await store.put({ pk: `CAMERA#${sessionId}`, sk: `SIGNAL#${createdAtMs}#${sequence}`, entity: "CAMERA_SIGNAL", sequence, familyId, fromUserId: userId, fromParticipantId: participantId, fromSide: side, viewerId, signalType: body.signalType, payload: body.payload, createdAtMs, expiresAtEpoch: Math.floor(Date.now() / 1000) + 300 });
    return { sequence, createdAtMs };
  }
}

async function notificationSettings(event, familyId, method) {
  const { children } = await familyAndChildren(event, familyId);
  const pk = `FAMILY#${familyId}`;
  const existing = await store.get(pk, "NOTIFICATION_SETTINGS");
  if (method === "GET") return {
    familyId, pushAvailable: pushAvailable(),
    children: Object.fromEntries(children.map((child) => [child.id, existing?.children?.[child.id] ?? { feeding: { enabled: false, intervalMinutes: 180 }, health: { pee: false, poop: false }, supplements: [] }]))
  };
  const input = bodyOf(event);
  if (!input.children || typeof input.children !== "object" || Array.isArray(input.children)) throw problem(400, "Notification settings are invalid");
  const validIds = new Set(children.map((child) => child.id));
  const normalized = {};
  for (const [childId, setting] of Object.entries(input.children)) {
    if (!validIds.has(childId) || !setting || typeof setting !== "object") throw problem(400, "Child notification settings are invalid");
    const feedingEnabled = setting.feeding?.enabled === true;
    const intervalMinutes = Number(setting.feeding?.intervalMinutes ?? 180);
    if (feedingEnabled && (!Number.isInteger(intervalMinutes) || intervalMinutes < 60 || intervalMinutes > 720)) throw problem(400, "Feeding reminder interval must be between 60 and 720 minutes");
    const supplements = Array.isArray(setting.supplements) ? setting.supplements : [];
    if (supplements.length > 20) throw problem(400, "Up to 20 supplements may be configured per child");
    normalized[childId] = {
      feeding: { enabled: feedingEnabled, intervalMinutes },
      health: { pee: setting.health?.pee === true, poop: setting.health?.poop === true },
      supplements: supplements.map((supplement) => {
        const id = requireUuid(supplement.id, "supplement.id");
        const name = requireString(supplement.name, "supplement.name", 60);
        const times = [...new Set(Array.isArray(supplement.times) ? supplement.times : [])];
        if (!times.length || times.length > 8 || times.some((time) => typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) throw problem(400, "Supplement reminder times are invalid");
        return { id, name, times: times.sort(), enabled: supplement.enabled !== false };
      }),
    };
  }
  const item = {
    pk, sk: "NOTIFICATION_SETTINGS", entity: "NOTIFICATION_SETTINGS", familyId,
    notificationPk: "NOTIFICATION_SETTINGS", notificationSk: familyId,
    children: normalized, updatedAt: nowIso(),
  };
  await store.put(item);
  return { familyId, pushAvailable: pushAvailable(), children: normalized };
}

async function registerDevice(event, familyId) {
  await membership(event, familyId);
  const input = bodyOf(event);
  try {
    return await registerPushDevice({ familyId, subject: subjectOf(event), deviceId: input.deviceId, token: input.token, platform: input.platform });
  } catch (error) {
    throw problem(400, error.message || "Push registration failed");
  }
}

async function cameraIceConfig(event, familyId, sessionId) {
  await membership(event, familyId);
  const camera = await store.get(`CAMERA#${sessionId}`, "META");
  if (!camera || camera.familyId !== familyId || camera.status === "ENDED" || camera.expiresAtEpoch < Math.floor(Date.now() / 1000)) {
    throw problem(404, "카메라 세션을 찾지 못했어요.");
  }
  if (!cameraSignalingChannelArn) throw problem(503, "외부 네트워크 연결 설정을 준비 중이에요.");
  const { ResourceEndpointList = [] } = await kinesisVideo.send(new GetSignalingChannelEndpointCommand({
    ChannelARN: cameraSignalingChannelArn,
    SingleMasterChannelEndpointConfiguration: { Protocols: ["HTTPS"], Role: "MASTER" },
  }));
  const endpoint = ResourceEndpointList.find(item => item.Protocol === "HTTPS")?.ResourceEndpoint;
  if (!endpoint) throw problem(503, "외부 네트워크 연결 주소를 가져오지 못했어요.");
  const signaling = new KinesisVideoSignalingClient({ region: process.env.AWS_REGION, endpoint });
  const { IceServerList = [] } = await signaling.send(new GetIceServerConfigCommand({
    ChannelARN: cameraSignalingChannelArn,
    ClientId: uuid().replaceAll("-", ""),
    Service: "TURN",
  }));
  const region = process.env.AWS_REGION ?? "ap-northeast-2";
  return {
    iceServers: [
      { urls: `stun:stun.kinesisvideo.${region}.amazonaws.com:443` },
      ...IceServerList.map(server => ({ urls: server.Uris, username: server.Username, credential: server.Password })),
    ],
  };
}

async function acceptInvite(event) {
  const subject = subjectOf(event);
  const user = await store.get(`USER#${subject}`, "PROFILE");
  if (!user) throw problem(403, "Initialize session first");
  const token = requireString(bodyOf(event).token, "token", 200);
  const hash = createHash("sha256").update(token).digest("hex");
  const invite = await store.get(`INVITE#${hash}`, "META");
  if (!invite || invite.expiresAtEpoch < Math.floor(Date.now() / 1000) || invite.usedBy) throw problem(409, "Invite is invalid or expired");
  await store.transact([
    { update: { Key: { pk: invite.pk, sk: invite.sk }, UpdateExpression: "SET usedBy = :userId", ExpressionAttributeValues: { ":userId": user.id, ":empty": null }, ConditionExpression: "usedBy = :empty" } },
    { put: { pk: `USER#${subject}`, sk: "PRIMARY_FAMILY", entity: "PRIMARY_FAMILY", familyId: invite.familyId, createdAt: nowIso() }, conditionExpression: "attribute_not_exists(pk) AND attribute_not_exists(sk)" },
    { put: { pk: `USER#${subject}`, sk: `MEMBER#${invite.familyId}`, entity: "MEMBERSHIP", familyId: invite.familyId, userId: user.id, subject, role: "PARENT", createdAt: nowIso() }, conditionExpression: "attribute_not_exists(pk) AND attribute_not_exists(sk)" },
    { put: { pk: `FAMILY#${invite.familyId}`, sk: `MEMBER#${user.id}`, entity: "MEMBERSHIP", familyId: invite.familyId, userId: user.id, subject, role: "PARENT", createdAt: nowIso() }, conditionExpression: "attribute_not_exists(pk) AND attribute_not_exists(sk)" },
  ]);
  return { familyId: invite.familyId };
}

async function route(event) {
  const method = event.requestContext?.http?.method ?? event.httpMethod;
  const path = event.rawPath ?? event.path;
  if (method === "OPTIONS") return response(204);
  if (method === "GET" && path === "/api/v1/session/config") return response(200, {
    authenticationRequired: authRequired,
    authDomain: authTokenUrl.replace(/\/oauth2\/token$/, ""),
    authClientId,
    legacyAuthRedirectUri,
  });
  if (method === "POST" && path === "/api/v1/auth/token") return response(200, await exchangeAuthCode(event));
  if (method === "POST" && path === "/api/v1/auth/refresh") return response(200, await refreshAuthSession(event));
  if (method === "POST" && path === "/api/v1/withdrawal/status") return response(200, await withdrawalStatus(bodyOf(event)));
  const subject = subjectOf(event);
  if (await store.get("USER#"+subject,"WITHDRAWAL")) throw problem(423,"탈퇴 및 삭제 요청을 접수해 계정 이용이 중지됐어요.");
  if (method === "POST" && path === "/api/v1/feedback") return response(201,await feedback(subject,bodyOf(event)));
  if (method === "POST" && path === "/api/v1/withdrawal") {
    if (!authRequired) throw problem(403,"Login required");
    const result = await withdraw(subject,bodyOf(event),event.requestContext.authorizer.jwt.claims["cognito:username"] ?? subject);
    const memberships = await store.query(`USER#${subject}`, { prefix: "MEMBER#" });
    await Promise.all(memberships.map((member) => removePushDevices(member.familyId, subject).catch((error) => console.error("Push cleanup failed", error.name))));
    return response(202,result);
  }
  const privacy = path.match(/^\/api\/v1\/preferences(?:\/([^/]+))?$/);
  if (privacy && ["GET","POST"].includes(method)) {
    const owner = privacy[1] ? (await membership(event,privacy[1])).role === "OWNER" : false;
    return response(200,await preferences(subject,privacy[1],owner,method==="POST" ? bodyOf(event) : undefined));
  }
  const camera = path.match(/^\/api\/v1\/families\/([^/]+)\/cameras(?:\/([^/]+))?$/);
  if (camera && ["GET", "POST", "DELETE"].includes(method)) return response(method === "POST" && !camera[2] ? 201 : 200, await cameraSession(event, camera[1], method, camera[2]));
  const cameraIce = path.match(/^\/api\/v1\/families\/([^/]+)\/cameras\/([^/]+)\/ice-config$/);
  if (cameraIce && method === "GET") return response(200, await cameraIceConfig(event, cameraIce[1], cameraIce[2]));
  const notificationConfig = path.match(/^\/api\/v1\/families\/([^/]+)\/notification-settings$/);
  if (notificationConfig && ["GET", "PUT"].includes(method)) return response(200, await notificationSettings(event, notificationConfig[1], method));
  const pushDevices = path.match(/^\/api\/v1\/families\/([^/]+)\/push-devices$/);
  if (pushDevices && method === "POST") return response(201, await registerDevice(event, pushDevices[1]));
  if (method === "POST" && path === "/api/v1/session") return response(200, await initializeSession(event));
  if (method === "POST" && path === "/api/v1/voice/transcriptions") return response(200, await transcribe(event));
  if (method === "POST" && path === "/api/v1/families/setup") return response(201, await setupFamily(event));
  if (method === "POST" && path === "/api/v1/invites/accept") return response(200, await acceptInvite(event));

  let match = path.match(/^\/api\/v1\/families\/([^/]+)$/);
  if (match && method === "GET") {
    const { family } = await familyAndChildren(event, match[1]);
    return response(200, { id: family.id, name: family.name, createdAt: family.createdAt, updatedAt: family.updatedAt });
  }
  match = path.match(/^\/api\/v1\/families\/([^/]+)\/children$/);
  if (match && method === "GET") return response(200, (await familyAndChildren(event, match[1])).children.map(publicChild));
  if (match && method === "POST") return response(201, await registerChild(event, match[1]));
  match = path.match(/^\/api\/v1\/families\/([^/]+)\/children\/([^/]+)$/);
  if (match && method === "PATCH") return response(200, await updateChild(event, match[1], match[2]));
  match = path.match(/^\/api\/v1\/families\/([^/]+)\/dashboard\/today$/);
  if (match && method === "GET") return response(200, await dashboard(event, match[1]));
  match = path.match(/^\/api\/v1\/families\/([^/]+)\/events$/);
  if (match && method === "GET") return response(200, await timeline(event, match[1]));
  match = path.match(/^\/api\/v1\/families\/([^/]+)\/events\/([^/]+)$/);
  if (match && method === "PATCH") return response(200, await updateFamilyEvent(event, match[1], match[2]));
  if (match && method === "DELETE") {
    await deleteFamilyEvent(event, match[1], match[2]);
    return response(204);
  }
  match = path.match(/^\/api\/v1\/families\/([^/]+)\/insights$/);
  if (match && method === "GET") return response(200, await insights(event, match[1]));
  match = path.match(/^\/api\/v1\/families\/([^/]+)\/ai\/answers$/);
  if (match && method === "GET") {
    const familyId = match[1];
    const { children } = await familyAndChildren(event, familyId);
    const target = event.queryStringParameters?.childId;
    const childId = target === undefined ? null : requireUuid(target, "childId");
    if (childId && !children.some(child => child.id === childId)) throw problem(403,"Family access denied");
    const subject = subjectOf(event);
    const consent = await reserve(subject, "ai", familyId, false);
    return response(200, { turns: await recentTurns(subject, familyId, childId, consent) });
  }
  if (match && method === "POST") return response(200, await liveAiAnswer(event, match[1]));
  match = path.match(/^\/api\/v1\/families\/([^/]+)\/voice\/parse$/);
  if (match && method === "POST") {
    const { children } = await familyAndChildren(event, match[1]);
    return response(200, { events: parseVoice(bodyOf(event).text, children) });
  }
  match = path.match(/^\/api\/v1\/families\/([^/]+)\/care-batches$/);
  if (match && method === "POST") return response(200, await careBatch(event, match[1]));
  match = path.match(/^\/api\/v1\/families\/([^/]+)\/formula-inventory$/);
  if (match && method === "GET") return response(200, await formulaInventory(event, match[1]));
  match = path.match(/^\/api\/v1\/families\/([^/]+)\/formula-products$/);
  if (match && method === "POST") return response(201, await createFormulaProduct(event, match[1]));
  match = path.match(/^\/api\/v1\/families\/([^/]+)\/formula-cans$/);
  if (match && method === "POST") return response(201, await openFormulaCan(event, match[1]));
  match = path.match(/^\/api\/v1\/families\/([^/]+)\/formula-cans\/([^/]+)\/adjustments$/);
  if (match && method === "POST") return response(201, await adjustFormula(event, match[1], match[2]));
  match = path.match(/^\/api\/v1\/families\/([^/]+)\/formula-cans\/([^/]+)\/close$/);
  if (match && method === "POST") {
    const can = await activeFormula(match[1]);
    await membership(event, match[1]);
    if (!can || can.id !== match[2]) throw problem(404, "Active formula can not found");
    await store.delete(`FAMILY#${match[1]}`, "FORMULA#ACTIVE");
    return response(204);
  }
  match = path.match(/^\/api\/v1\/families\/([^/]+)\/health\/(temperatures|medications|symptoms)$/);
  if (match && method === "POST") return response(201, await healthRecord(event, match[1], { temperatures: "TEMPERATURE", medications: "MEDICATION", symptoms: "SYMPTOM" }[match[2]]));
  match = path.match(/^\/api\/v1\/families\/([^/]+)\/health-records$/);
  if (match && method === "GET") return response(200, await healthHistory(event, match[1]));
  match = path.match(/^\/api\/v1\/families\/([^/]+)\/growth-measurements$/);
  if (match && method === "POST") return response(201, await growth(event, match[1]));
  if (match && method === "GET") return response(200, await growthHistory(event, match[1]));
  match = path.match(/^\/api\/v1\/families\/([^/]+)\/invites$/);
  if (match && method === "POST") return response(201, await createInvite(event, match[1]));
  if (method === "POST" && path === "/api/v1/events/feedings") return response(201, await recordFeeding(event));
  if (method === "POST" && path === "/api/v1/events/diapers") return response(201, await recordDiaper(event));
  if (method === "POST" && path === "/api/v1/events/vomits") return response(201, await recordVomit(event));
  if (method === "POST" && path === "/api/v1/events/sleeps/start") return response(201, await startSleep(event));
  match = path.match(/^\/api\/v1\/events\/sleeps\/([^/]+)\/end$/);
  if (match && method === "POST") return response(200, await endSleep(event, match[1]));
  throw problem(404, "Endpoint not found");
}

export async function handler(event) {
  try {
    return withCors(event, await route(event));
  } catch (error) {
    const status = Number(error.status) || (error.name === "ConditionalCheckFailedException" || error.name === "TransactionCanceledException" ? 409 : 500);
    if (status >= 500) console.error(JSON.stringify({ message: error.message, name: error.name, stack: error.stack }));
    return withCors(event, response(status, {
      type: "about:blank",
      title: status === 500 ? "Internal Server Error" : "Request failed",
      status,
      detail: status === 500 ? "서버에서 요청을 처리하지 못했습니다" : error.message,
    }));
  }
}
