import test from "node:test";
import assert from "node:assert/strict";

delete process.env.AWS_PROFILE;
Object.assign(process.env, {
  AWS_ACCESS_KEY_ID: "test", AWS_SECRET_ACCESS_KEY: "test",
  PUSH_PLATFORM_APPLICATION_ARN: "arn:aws:sns:ap-northeast-2:000000000000:app/APNS/test",
  AUTH_REQUIRED: "true",
});
const { store } = await import("../src/store.mjs");
const { notificationScheduler } = await import("../src/push.mjs");
const { handler } = await import("../src/handler.mjs");
const familyId = "11111111-1111-4111-8111-111111111111";

function setup(t, subjects, childName = "하늘") {
  const now = Date.parse("2026-12-19T00:30:00+09:00");
  t.mock.method(Date, "now", () => now);
  const rows = new Map();
  const alerts = [];
  t.mock.method(store, "get", async (pk, sk) =>
    sk === "MEMBER#" + familyId ? { role: "OWNER" } : rows.get(pk + sk));
  t.mock.method(store, "put", async item => rows.set(item.pk + item.sk, item));
  t.mock.method(store, "queryIndex", async () => [{ familyId, children: { baby: {
    feeding: { enabled: true, intervalMinutes: 120 },
    health: { pee: true, poop: true },
    supplements: [{ id: "test", name: "비타민D", times: ["00:30"] }],
  } } }]);
  t.mock.method(store, "query", async (pk, { prefix }) => ({
    "CHILD#": [{ id: "baby", name: childName }],
    "EVENT#": [
      { id: "f", childId: "baby", eventType: "FEEDING", occurredAt: new Date(now - 7200000).toISOString() },
      { id: "d", childId: "baby", eventType: "DIAPER", diaperType: "BOTH", occurredAt: new Date(now - 43200000).toISOString() },
    ],
    "PUSH_DEVICE#": subjects.map(subject => ({ subject, endpointArn: "endpoint-" + subject })),
  })[prefix] ?? []);
  t.mock.method(globalThis, "fetch", async (url, { body }) => {
    const params = new URLSearchParams(body);
    const payload = JSON.parse(params.get("Message"));
    const { alert } = JSON.parse(payload.APNS).aps;
    assert.equal(payload.default, alert.body);
    alerts.push({ ...alert, target: params.get("TargetArn") });
    return new Response("<MessageId>test</MessageId>");
  });
  return alerts;
}

test("scheduled alerts name the child with only the category as text, and a second poll does not repeat them", async t => {
  const alerts = setup(t, ["parent"]);
  assert.deepEqual(await notificationScheduler(), { sent: 4 });
  assert.deepEqual(await notificationScheduler(), { sent: 0 });
  assert.deepEqual(alerts, [
    "🍼 수유 시간이에요.", "💧 소변 기록을 확인해 주세요.",
    "💩 대변 기록을 확인해 주세요.", "💊 영양제를 챙겨주세요.",
  ].map(body => ({ title: "하늘", body, target: "endpoint-parent" })));
  assert.ok(alerts.every(alert => !alert.body.includes("비타민D")), "supplement names stay out of alerts");
});

test("scheduled alerts fall back to the app name when a child has no usable name", async t => {
  const alerts = setup(t, ["parent"], "  ");
  await notificationScheduler();
  assert.equal(alerts.length, 4);
  assert.ok(alerts.every(alert => alert.title === "BabyLog"));
});

test("camera alert excludes sender and omits device name", async t => {
  const alerts = setup(t, ["sender", "parent"]);
  const result = await handler({
    rawPath: "/api/v1/families/" + familyId + "/cameras",
    requestContext: { http: { method: "POST" }, authorizer: { jwt: { claims: { sub: "sender" } } } },
    body: JSON.stringify({ deviceName: "비공개 카메라" }),
  });
  assert.equal(result.statusCode, 201);
  assert.deepEqual(alerts, [{ title: "BabyLog", body: "📹 가족 홈캠이 시작됐어요.", target: "endpoint-parent" }]);
});
