import { createHash, createHmac } from "node:crypto";
import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { SignatureV4 } from "@smithy/signature-v4";
import { store } from "./store.mjs";
import { seoulDate, nowIso } from "./domain.mjs";

const platformApplicationArn = process.env.PUSH_PLATFORM_APPLICATION_ARN ?? "";
const region = process.env.AWS_REGION ?? "ap-northeast-2";
const credentials = defaultProvider();
class NodeSha256 {
  constructor(key) { this.value = key ? createHmac("sha256", key) : createHash("sha256"); }
  update(data) { this.value.update(data); return this; }
  digest() { return this.value.digest(); }
}
const signer = new SignatureV4({ service: "sns", region, credentials, sha256: NodeSha256 });

async function snsRequest(action, params) {
  const body = new URLSearchParams({ Action: action, Version: "2010-03-31", ...params }).toString();
  const request = await signer.sign({
    protocol: "https:", hostname: `sns.${region}.amazonaws.com`, method: "POST", path: "/",
    headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8", host: `sns.${region}.amazonaws.com` }, body,
  });
  const response = await fetch(`${request.protocol}//${request.hostname}${request.path}`, { method: request.method, headers: request.headers, body: request.body });
  const text = await response.text();
  if (!response.ok) {
    const code = text.match(/<Code>([^<]+)<\/Code>/)?.[1] ?? "SNSRequestFailed";
    const message = text.match(/<Message>([^<]+)<\/Message>/)?.[1] ?? "SNS request failed";
    throw Object.assign(new Error(message), { name: code, response: text });
  }
  return text;
}

function xmlValue(xml, name) {
  return xml.match(new RegExp(`<${name}>([^<]+)</${name}>`))?.[1];
}

export function pushAvailable() {
  return Boolean(platformApplicationArn);
}

export async function registerPushDevice({ familyId, subject, deviceId, token, platform = "ios" }) {
  if (!pushAvailable()) return { enabled: false, registered: false };
  if (platform !== "ios") throw new Error("Android push is not configured yet");
  const id = String(deviceId ?? "").slice(0, 80);
  const value = String(token ?? "");
  if (!/^[A-Za-z0-9._:-]{8,80}$/.test(id) || value.length < 32 || value.length > 4096) throw new Error("Invalid push registration");
  const pk = `FAMILY#${familyId}`;
  const sk = `PUSH_DEVICE#${id}`;
  const existing = await store.get(pk, sk);
  if (existing && existing.subject !== subject) throw new Error("Device is registered to another family member");
  const endpointArn = existing?.endpointArn
    ? (await snsRequest("SetEndpointAttributes", { EndpointArn: existing.endpointArn, "Attributes.entry.1.key": "Token", "Attributes.entry.1.value": value, "Attributes.entry.2.key": "Enabled", "Attributes.entry.2.value": "true" }), existing.endpointArn)
    : xmlValue(await snsRequest("CreatePlatformEndpoint", { PlatformApplicationArn: platformApplicationArn, Token: value, CustomUserData: createHash("sha256").update(familyId+":"+subject).digest("hex") }), "EndpointArn");
  if (!endpointArn) throw new Error("Could not register push endpoint");
  const item = {
    pk, sk, entity: "PUSH_DEVICE", familyId, deviceId: id, subject,
    endpointArn, platform, updatedAt: nowIso(),
  };
  await store.put(item);
  return { enabled: true, registered: true };
}

async function sendToEndpoint(endpointArn, title, body) {
  const platform = platformApplicationArn.includes("/APNS_SANDBOX/") ? "APNS_SANDBOX" : "APNS";
  const payload = {
    default: body,
    [platform]: JSON.stringify({ aps: { alert: { title, body }, sound: "default" } }),
  };
  const result = await snsRequest("Publish", { MessageStructure: "json", Message: JSON.stringify(payload), TargetArn: endpointArn });
  const messageId = xmlValue(result, "MessageId");
  if (!messageId) throw new Error("Missing SNS message ID");
  return messageId;
}

async function eligibleDevices(familyId, exceptSubject) {
  const devices = await store.query(`FAMILY#${familyId}`, { prefix: "PUSH_DEVICE#", consistent: true });
  const targets = [];
  for (const device of devices) {
    if (!device.endpointArn || !device.subject || device.subject === exceptSubject) continue;
    const pk = "USER#"+device.subject;
    if (await store.get(pk,"MEMBER#"+familyId) && !await store.get(pk,"WITHDRAWAL")) targets.push(device);
  }
  return [...new Map(targets.map(device => [device.endpointArn, device])).values()];
}

export async function notifyFamily(familyId, title, body, { exceptSubject } = {}) {
  if (!pushAvailable()) return 0;
  const targets = await eligibleDevices(familyId, exceptSubject);
  const settled = await Promise.allSettled(targets.map((device) => sendToEndpoint(device.endpointArn, title, body)));
  return settled.filter((result) => result.status === "fulfilled").length;
}

function localParts(date = new Date()) {
  const values = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  return Object.fromEntries(values.map(({ type, value }) => [type, value]));
}

function sendKey(familyId, key) {
  return createHash("sha256").update(`${familyId}:${key}`).digest("hex").slice(0, 40);
}

const reminderBodies = {
  feed: "🍼 수유 시간이에요.",
  pee: "💧 소변 기록을 확인해 주세요.",
  poop: "💩 대변 기록을 확인해 주세요.",
  supplement: "💊 영양제를 챙겨주세요.",
};

const DEFAULT_REMINDER_TITLE = "BabyLog";

// Each reminder belongs to one child, so the title says whose it is. The body stays a plain
// category: no amounts, times or supplement names reach the lock screen.
function reminderTitle(child) {
  const name = typeof child?.name === "string" ? child.name.trim() : "";
  return name || DEFAULT_REMINDER_TITLE;
}

async function sendOnce(familyId, kind, eventKey, child) {
  const key = `${kind}:${eventKey}`;
  const id = sendKey(familyId, key);
  const pk = `FAMILY#${familyId}`;
  const sk = `NOTIFICATION_SENT#${id}`;
  const previous = await store.get(pk, sk);
  // Older records lack a status. Never replay those reminders.
  if (previous && previous.status !== "RETRY") return false;
  const devices = await eligibleDevices(familyId);
  const targets = devices.filter(device => !previous || previous.pending.includes(sendKey(familyId, device.endpointArn)));
  if (!targets.length) return false;

  const attempts = (previous?.attempts ?? 0) + 1;
  const claim = {
    pk, sk, entity: "NOTIFICATION_SENT", status: "PENDING", attempts,
    createdAt: previous?.createdAt ?? nowIso(), expiresAtEpoch: Math.floor(Date.now() / 1000) + 14 * 86400,
  };
  try {
    if (previous) {
      await store.put(claim, "#state = :retry AND attempts = :old", { "#state": "status" },
        { ":retry": "RETRY", ":old": previous.attempts });
    } else {
      await store.put(claim, "attribute_not_exists(pk) AND attribute_not_exists(sk)");
    }
  } catch (error) {
    if (error.name === "ConditionalCheckFailedException") return false;
    throw error;
  }
  const results = await Promise.allSettled(targets.map(device =>
    sendToEndpoint(device.endpointArn, reminderTitle(child), reminderBodies[kind])));
  const pending = [];
  const messageIds = previous?.messageIds ?? [];
  for (const [index, result] of results.entries()) {
    if (result.status === "fulfilled") messageIds.push(result.value);
    else {
      pending.push(sendKey(familyId, targets[index].endpointArn));
      console.warn("SNS publish failed", result.reason?.name ?? "UnknownError", attempts);
    }
  }
  const status = !pending.length ? "ACCEPTED" : attempts < 3 ? "RETRY" : "FAILED";
  await store.put({ ...claim, status, pending, messageIds, updatedAt: nowIso() });
  console.info("SNS reminder", { status, attempts, accepted: results.length - pending.length, failed: pending.length });
  return results.length > pending.length;
}

export async function notificationScheduler() {
  if (!pushAvailable()) return { skipped: "push platform is not configured" };
  const settingsRows = await store.queryIndex("NotificationSettingsIndex", "notificationPk", "NOTIFICATION_SETTINGS");
  const now = Date.now();
  const recentMinutes = new Set(Array.from({ length: 4 }, (_, index) => {
    const part = localParts(new Date(now - index * 60_000));
    return `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}`;
  }));
  let sent = 0;
  for (const row of settingsRows) {
    const familyId = row.familyId ?? row.notificationSk;
    if (!familyId) continue;
    const [children, events, devices] = await Promise.all([
      store.query(`FAMILY#${familyId}`, { prefix: "CHILD#" }),
      store.query(`FAMILY#${familyId}`, { prefix: "EVENT#", scanForward: false }),
      store.query(`FAMILY#${familyId}`, { prefix: "PUSH_DEVICE#" }),
    ]);
    if (!devices.some((device) => device.endpointArn)) continue;
    for (const child of children) {
      const setting = row.children?.[child.id] ?? {};
      const childEvents = events.filter((item) => item.childId === child.id);
      const feed = childEvents.find((item) => item.eventType === "FEEDING");
      if (setting.feeding?.enabled && setting.feeding.intervalMinutes && feed) {
        const dueAt = new Date(feed.occurredAt).getTime() + setting.feeding.intervalMinutes * 60000;
        if (now >= dueAt) sent += Number(await sendOnce(familyId, "feed", `${child.id}:${feed.id}`, child));
      }
      for (const [kind, enabled, match] of [
        ["pee", setting.health?.pee === true, item => item.eventType === "DIAPER" && ["PEE", "BOTH"].includes(item.diaperType)],
        ["poop", setting.health?.poop === true, item => item.eventType === "DIAPER" && ["POOP", "BOTH"].includes(item.diaperType)],
      ]) {
        if (!enabled) continue;
        const last = childEvents.find(match);
        if (!last) continue;
        const threshold = kind === "pee" ? 6 : 12;
        if (now >= new Date(last.occurredAt).getTime() + threshold * 3600000) {
          sent += Number(await sendOnce(familyId, kind, `${child.id}:${last.id}`, child));
        }
      }
      for (const supplement of setting.supplements ?? []) {
        if (supplement.enabled === false) continue;
        for (const time of supplement.times ?? []) {
          const matchingMinute = [...recentMinutes].find((value) => value.endsWith(` ${time}`));
          if (matchingMinute) {
            sent += Number(await sendOnce(familyId, "supplement", `${child.id}:${supplement.id}:${matchingMinute}`, child));
          }
        }
      }
    }
  }
  return { sent };
}

export async function removePushDevices(familyId, subject) {
  const devices = await store.query(`FAMILY#${familyId}`, { prefix: "PUSH_DEVICE#", consistent: true });
  await Promise.all(devices.filter((device) => device.subject === subject).map(async (device) => {
    try { if (device.endpointArn) await snsRequest("DeleteEndpoint", { EndpointArn: device.endpointArn }); } catch (error) { if (error.name !== "NotFound") throw error; }
    await store.delete(device.pk, device.sk);
  }));
}
