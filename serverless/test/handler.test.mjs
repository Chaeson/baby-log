import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
process.env.NODE_ENV = "test";
process.env.AUTH_TOKEN_URL = "https://auth.example.com/oauth2/token";
process.env.AUTH_CLIENT_ID = "client-id";
process.env.AUTH_REDIRECT_URI = "https://app.example.com/dashboard";
const { handler, setOpenAiKeyForTest } = await import("../src/handler.mjs");
import { store } from "../src/store.mjs";

let data;

function key(pk, sk) {
  return `${pk}\u0000${sk}`;
}

beforeEach(() => {
  data = new Map();
  store.get = async (pk, sk) => structuredClone(data.get(key(pk, sk)) ?? null);
  store.put = async (item, condition) => {
    const itemKey = key(item.pk, item.sk);
    if (condition?.includes("attribute_not_exists") && data.has(itemKey)) {
      const error = new Error("conditional failure");
      error.name = "ConditionalCheckFailedException";
      throw error;
    }
    data.set(itemKey, structuredClone(item));
    return item;
  };
  store.query = async (pk, options = {}) => [...data.values()]
    .filter((item) => item.pk === pk)
    .filter((item) => !options.prefix || item.sk.startsWith(options.prefix))
    .filter((item) => options.from === undefined || (item.sk >= options.from && item.sk <= options.to))
    .sort((a, b) => options.scanForward === false ? b.sk.localeCompare(a.sk) : a.sk.localeCompare(b.sk))
    .map((item) => structuredClone(item));
  store.transact = async (actions) => {
    for (const action of actions) {
      if (action.put) await store.put(action.put, action.conditionExpression);
      else if (action.update) {
        const itemKey = key(action.update.Key.pk, action.update.Key.sk);
        const item = data.get(itemKey);
        if (!item || item.endedAt !== null) throw new Error("conditional update failure");
        data.set(itemKey, { ...item, endedAt: action.update.ExpressionAttributeValues[":endedAt"], updatedAt: action.update.ExpressionAttributeValues[":endedAt"] });
      } else if (action.delete) {
        data.delete(key(action.delete.Key.pk, action.delete.Key.sk));
      }
    }
  };
});

function event(method, path, body) {
  return {
    rawPath: path,
    body: body === undefined ? undefined : JSON.stringify(body),
    requestContext: {
      http: { method },
      authorizer: { jwt: { claims: { sub: "00000000-0000-4000-8000-000000000123" } } },
    },
  };
}

test("session, family setup, feeding and dashboard keep the existing API contract", async () => {
  const session = await handler(event("POST", "/api/v1/session"));
  assert.equal(session.statusCode, 200);
  assert.equal(JSON.parse(session.body).familyId, null);

  const setup = await handler(event("POST", "/api/v1/families/setup", {
    name: "우리 가족",
    children: [{ name: "첫째", birthOrder: 1 }, { name: "둘째", birthOrder: 2 }],
  }));
  assert.equal(setup.statusCode, 201, setup.body);
  const workspace = JSON.parse(setup.body);
  assert.equal(workspace.children.length, 2);
  const resumedSession = JSON.parse((await handler(event("POST", "/api/v1/session"))).body);
  assert.equal(resumedSession.familyId, workspace.family.id);

  const feeding = await handler(event("POST", "/api/v1/events/feedings", {
    childId: workspace.children[0].id,
    amountMl: 120,
    burped: true,
    occurredAt: new Date(Date.now() - 1000).toISOString(),
  }));
  assert.equal(feeding.statusCode, 201, feeding.body);

  const requestId = "00000000-0000-4000-8000-000000000777";
  const batchBody = { requestId, events: [{ childId: workspace.children[0].id, type: "FEEDING", amountMl: 80 }] };
  const firstBatch = await handler(event("POST", `/api/v1/families/${workspace.family.id}/care-batches`, batchBody));
  const retriedBatch = await handler(event("POST", `/api/v1/families/${workspace.family.id}/care-batches`, batchBody));
  assert.equal(firstBatch.statusCode, 200, firstBatch.body);
  assert.equal(retriedBatch.statusCode, 200, retriedBatch.body);

  const dashboard = await handler(event("GET", `/api/v1/families/${workspace.family.id}/dashboard/today`));
  assert.equal(dashboard.statusCode, 200, dashboard.body);
  const snapshot = JSON.parse(dashboard.body);
  assert.equal(snapshot.children[0].feedingTotalMl, 200);
  assert.equal(snapshot.children[0].currentState.lastFeeding.amountMl, 80);
  assert.equal(snapshot.children[1].feedingTotalMl, 0);

  const sleepStart = await handler(event("POST", "/api/v1/events/sleeps/start", { childId: workspace.children[1].id }));
  assert.equal(sleepStart.statusCode, 201, sleepStart.body);
  const sleep = JSON.parse(sleepStart.body);
  const sleeping = JSON.parse((await handler(event("GET", `/api/v1/families/${workspace.family.id}/dashboard/today`))).body);
  assert.equal(sleeping.children[1].currentState.sleep.status, "SLEEPING");
  const sleepEnd = await handler(event("POST", `/api/v1/events/sleeps/${sleep.id}/end`, {}));
  assert.equal(sleepEnd.statusCode, 200, sleepEnd.body);
  const awake = JSON.parse((await handler(event("GET", `/api/v1/families/${workspace.family.id}/dashboard/today`))).body);
  assert.equal(awake.children[1].currentState.sleep.status, "AWAKE");

  const completedSleep = await handler(event("POST", "/api/v1/events/sleeps/start", {
    childId: workspace.children[0].id,
    startedAt: "2026-09-07T00:00:00.000Z",
    endedAt: "2026-09-07T01:00:00.000Z",
    memo: "수기 입력",
  }));
  assert.equal(completedSleep.statusCode, 201, completedSleep.body);
  assert.equal(JSON.parse(completedSleep.body).endedAt, "2026-09-07T01:00:00.000Z");
  const afterCompletedSleep = JSON.parse((await handler(event("GET", `/api/v1/families/${workspace.family.id}/dashboard/today`))).body);
  assert.equal(afterCompletedSleep.children[0].currentState.sleep.status, "AWAKE");
});

test("a family member can update and delete care records without breaking sleep lookup", async () => {
  await handler(event("POST", "/api/v1/session"));
  const setup = await handler(event("POST", "/api/v1/families/setup", {
    name: "수정 테스트 가족",
    children: [{ name: "첫째", birthOrder: 1 }],
  }));
  const workspace = JSON.parse(setup.body);
  const familyId = workspace.family.id;
  const childId = workspace.children[0].id;
  const now = Date.now();
  const originalAt = new Date(now - 10 * 60_000).toISOString();
  const changedAt = new Date(now - 5 * 60_000).toISOString();

  const feeding = JSON.parse((await handler(event("POST", "/api/v1/events/feedings", {
    childId, amountMl: 100, occurredAt: originalAt,
  }))).body);
  const updated = await handler(event("PATCH", `/api/v1/families/${familyId}/events/${feeding.id}`, {
    occurredAt: changedAt, amountMl: 130, burped: true, memo: "수정됨",
  }));
  assert.equal(updated.statusCode, 200, updated.body);
  assert.equal(JSON.parse(updated.body).amountMl, 130);

  const sleep = JSON.parse((await handler(event("POST", "/api/v1/events/sleeps/start", {
    childId, startedAt: originalAt,
  }))).body);
  const movedSleep = await handler(event("PATCH", `/api/v1/families/${familyId}/events/${sleep.id}`, {
    startedAt: changedAt, memo: "시작 시각 수정",
  }));
  assert.equal(movedSleep.statusCode, 200, movedSleep.body);
  const ended = await handler(event("POST", `/api/v1/events/sleeps/${sleep.id}/end`, { endedAt: new Date(now).toISOString() }));
  assert.equal(ended.statusCode, 200, ended.body);

  const deletedFeeding = await handler(event("DELETE", `/api/v1/families/${familyId}/events/${feeding.id}`));
  assert.equal(deletedFeeding.statusCode, 204, deletedFeeding.body);
  const deletedSleep = await handler(event("DELETE", `/api/v1/families/${familyId}/events/${sleep.id}`));
  assert.equal(deletedSleep.statusCode, 204, deletedSleep.body);

  const timelineRequest = event("GET", `/api/v1/families/${familyId}/events`);
  timelineRequest.queryStringParameters = {
    from: new Date(now - 60 * 60_000).toISOString(),
    to: new Date(now + 60 * 60_000).toISOString(),
  };
  const timeline = JSON.parse((await handler(timelineRequest)).body);
  assert.deepEqual(timeline.events, []);
});

test("public config works while protected requests require an API Gateway JWT", async () => {
  const config = await handler({ rawPath: "/api/v1/session/config", requestContext: { http: { method: "GET" } } });
  assert.deepEqual(JSON.parse(config.body), { authenticationRequired: true });

  const denied = await handler({ rawPath: "/api/v1/session", requestContext: { http: { method: "POST" } } });
  assert.equal(denied.statusCode, 401);
});

test("public PKCE exchange forwards only the fixed Cognito client configuration", async () => {
  const originalFetch = globalThis.fetch;
  let upstream;
  globalThis.fetch = async (url, init) => {
    upstream = { url, init };
    return Response.json({ access_token: "access-token", id_token: "id-token", refresh_token: "refresh-token", expires_in: 3600, token_type: "Bearer" });
  };
  try {
    const result = await handler(event("POST", "/api/v1/auth/token", {
      code: "authorization-code",
      codeVerifier: "a".repeat(64),
      clientId: "attacker-controlled-client",
      redirectUri: "https://attacker.example.com",
    }));

    assert.equal(result.statusCode, 200, result.body);
    assert.deepEqual(JSON.parse(result.body), { idToken: "id-token", refreshToken: "refresh-token", expiresIn: 3600 });
    assert.equal(upstream.url, "https://auth.example.com/oauth2/token");
    const form = new URLSearchParams(upstream.init.body);
    assert.equal(form.get("client_id"), "client-id");
    assert.equal(form.get("redirect_uri"), "https://app.example.com/dashboard");
    assert.equal(form.get("code"), "authorization-code");
    assert.equal(form.get("code_verifier"), "a".repeat(64));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("refreshes a browser session with the fixed Cognito client configuration", async () => {
  const originalFetch = globalThis.fetch;
  let upstream;
  globalThis.fetch = async (url, init) => {
    upstream = { url, init };
    return Response.json({ id_token: "renewed-id-token", expires_in: 86_400, token_type: "Bearer" });
  };
  try {
    const result = await handler(event("POST", "/api/v1/auth/refresh", { refreshToken: "refresh-token" }));

    assert.equal(result.statusCode, 200, result.body);
    assert.deepEqual(JSON.parse(result.body), { idToken: "renewed-id-token", expiresIn: 86_400 });
    assert.equal(upstream.url, "https://auth.example.com/oauth2/token");
    const form = new URLSearchParams(upstream.init.body);
    assert.equal(form.get("grant_type"), "refresh_token");
    assert.equal(form.get("client_id"), "client-id");
    assert.equal(form.get("refresh_token"), "refresh-token");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("records a poop command as a combined pee and poop event", async () => {
  const session = await handler(event("POST", "/api/v1/session"));
  const setup = await handler(event("POST", "/api/v1/families/setup", { name: "우리 가족", children: [{ name: "첫째", birthOrder: 1 }] }));
  assert.equal(session.statusCode, 200);
  const workspace = JSON.parse(setup.body);

  const result = await handler(event("POST", "/api/v1/events/diapers", { childId: workspace.children[0].id, diaperType: "POOP" }));

  assert.equal(result.statusCode, 201, result.body);
  assert.equal(JSON.parse(result.body).diaperType, "BOTH");
});

test("clearing a completed sleep end time makes the child sleep again", async () => {
  await handler(event("POST", "/api/v1/session"));
  const setup = await handler(event("POST", "/api/v1/families/setup", { name: "우리 가족", children: [{ name: "첫째", birthOrder: 1 }] }));
  const workspace = JSON.parse(setup.body);
  const completed = await handler(event("POST", "/api/v1/events/sleeps/start", {
    childId: workspace.children[0].id,
    startedAt: "2026-12-01T00:00:00.000Z",
    endedAt: "2026-12-01T01:00:00.000Z",
  }));
  const sleep = JSON.parse(completed.body);

  const updated = await handler(event("PATCH", `/api/v1/families/${workspace.family.id}/events/${sleep.id}`, { endedAt: null }));
  const dashboard = await handler(event("GET", `/api/v1/families/${workspace.family.id}/dashboard/today`));

  assert.equal(updated.statusCode, 200, updated.body);
  assert.equal(JSON.parse(updated.body).endedAt, null);
  assert.equal(JSON.parse(dashboard.body).children[0].currentState.sleep.status, "SLEEPING");

  const ended = await handler(event("POST", `/api/v1/events/sleeps/${sleep.id}/end`, {}));
  assert.equal(ended.statusCode, 200, ended.body);
});

test("authenticated multipart audio is forwarded without exposing the API key", async () => {
  setOpenAiKeyForTest("test-secret-key");
  const originalFetch = globalThis.fetch;
  let upstream;
  globalThis.fetch = async (url, init) => {
    upstream = { url, init };
    return Response.json({ text: "첫째 분유 120" });
  };
  try {
    const form = new FormData();
    form.append("audio", new Blob([Buffer.from("fake-audio")], { type: "audio/webm" }), "voice.webm");
    const request = new Request("https://local.test", { method: "POST", body: form });
    const raw = Buffer.from(await request.arrayBuffer());
    const upload = event("POST", "/api/v1/voice/transcriptions");
    upload.headers = { "content-type": request.headers.get("content-type") };
    upload.body = raw.toString("base64");
    upload.isBase64Encoded = true;
    const result = await handler(upload);
    assert.equal(result.statusCode, 200, result.body);
    assert.equal(JSON.parse(result.body).text, "첫째 분유 120");
    assert.equal(upstream.url, "https://api.openai.com/v1/audio/transcriptions");
    assert.equal(upstream.init.headers.Authorization, "Bearer test-secret-key");
    assert.equal(result.body.includes("test-secret-key"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
