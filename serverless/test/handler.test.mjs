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
  store.update = async ({pk,sk},expr,values,names,condition) => {
    assert.match(condition, /#used < :limit/);
    const used = data.get(key(pk,sk))?.used ?? 0;
    if (used >= values[":limit"]) throw Object.assign(new Error(),{name:"ConditionalCheckFailedException"});
    data.set(key(pk,sk),{pk,sk,used:used+1});
  };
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

test("feedback is private, consent is opt-in, withdrawal blocks stale tokens",async()=>{
  const call = (path,body)=>handler(event(body?"POST":"GET","/api/v1/"+path,body));
  assert.equal(JSON.parse((await call("preferences")).body).ai,false);
  assert.equal((await call("feedback",{message:"  "})).statusCode,400);
  assert.equal((await call("feedback",{message:"버튼 개선"})).statusCode,201);
  assert.equal((await store.query("FEEDBACK"))[0].message,"버튼 개선");
  assert.notEqual((await call("feedback")).statusCode,200);
  assert.equal((await call("withdrawal",{confirm:"취소"})).statusCode,400);
  assert.equal((await call("withdrawal",{confirm:"탈퇴"})).statusCode,202);
  assert.equal((await call("session",{})).statusCode,423);
  assert.equal((await store.query("WITHDRAWALS")).length,1);
});

test("voice parsing accepts the family's child names and nicknames", async () => {
  await handler(event("POST", "/api/v1/session"));
  const setup = JSON.parse((await handler(event("POST", "/api/v1/families/setup", {
    name: "음성 가족", children: [{ name: "윤이", nickname: "윤", birthOrder: 1 }, { name: "원이", birthOrder: 2 }],
  }))).body);
  const result = await handler(event("POST", `/api/v1/families/${setup.family.id}/voice/parse`, {
    text: "윤이 분유 120 먹었어 원이 응가했어",
  }));
  assert.equal(result.statusCode, 200, result.body);
  assert.deepEqual(JSON.parse(result.body).events, [
    { childId: setup.children[0].id, type: "FEEDING", amountMl: 120 },
    { childId: setup.children[1].id, type: "POOP", amountMl: null },
  ]);
  const recognized = await handler(event("POST", `/api/v1/families/${setup.family.id}/voice/parse`, {
    text: "윤이 분뇨 사십밀리 먹었어 원이 분유 백이십 ml 먹었어",
  }));
  assert.equal(recognized.statusCode, 200, recognized.body);
  assert.deepEqual(JSON.parse(recognized.body).events.map(({ type, amountMl }) => ({ type, amountMl })), [
    { type: "FEEDING", amountMl: 40 }, { type: "FEEDING", amountMl: 120 },
  ]);
});

test("another family cannot read records, write events or authorize family AI",async()=>{
  await handler(event("POST","/api/v1/session"));
  const {family,children}=JSON.parse((await handler(event("POST","/api/v1/families/setup",{name:"가족",children:[{name:"아이",birthOrder:1}]}))).body);
  const path="/api/v1/preferences/"+family.id;
  const settings={version:1,familyAi:true,ai:true,aiVersion:2,voice:false};
  assert.equal(JSON.parse((await handler(event("POST",path,settings))).body).familyAi,true);
  for(const req of [event("GET","/api/v1/families/"+family.id),event("POST",path,settings),event("POST","/api/v1/events/vomits",{childId:children[0].id})]){
    req.requestContext.authorizer.jwt.claims.sub="outsider";
    assert.equal((await handler(req)).statusCode,403);
  }
  const {reserve}=await import("../src/privacy.mjs");
  const subject=event().requestContext.authorizer.jwt.claims.sub;
  for(let i=0;i<Number(process.env.AI_DAILY_LIMIT??20);i++) await reserve(subject,"ai",family.id);
  await assert.rejects(reserve(subject,"ai",family.id),{status:429});
  await handler(event("POST",path,{...settings,familyAi:false}));
  await assert.rejects(reserve(subject,"ai",family.id),{status:412});
});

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

test("birth dates and vomit records are stored as child-scoped care data", async () => {
  await handler(event("POST", "/api/v1/session"));
  const setup = JSON.parse((await handler(event("POST", "/api/v1/families/setup", {
    name: "건강 기록 가족", children: [{ name: "첫째", birthOrder: 1, birthDate: "2026-10-01" }],
  }))).body);
  const childId = setup.children[0].id;
  const familyId = setup.family.id;
  const updated = await handler(event("PATCH", `/api/v1/families/${familyId}/children/${childId}`, { birthDate: "2026-10-02" }));
  assert.equal(updated.statusCode, 200, updated.body);
  assert.equal(JSON.parse(updated.body).birthDate, "2026-10-02");
  const vomit = await handler(event("POST", "/api/v1/events/vomits", { childId, memo: "소량", occurredAt:"2026-12-02T01:00:00.000Z" }));
  assert.equal(vomit.statusCode, 201, vomit.body);
  const timelineRequest = event("GET", `/api/v1/families/${familyId}/events`);
  timelineRequest.queryStringParameters = { from: "2026-12-01T00:00:00.000Z", to: "2026-12-03T00:00:00.000Z" };
  const timelineResponse = await handler(timelineRequest);
  assert.equal(timelineResponse.statusCode, 200, timelineResponse.body);
  const timeline = JSON.parse(timelineResponse.body);
  assert.equal(timeline.events.find((item) => item.eventType === "VOMIT")?.memo, "소량");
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
  assert.deepEqual(JSON.parse(config.body), {
    authenticationRequired: true,
    authDomain: "https://auth.example.com",
    authClientId: "client-id",
    legacyAuthRedirectUri: "",
  });

  const preflight = await handler({ rawPath: "/api/v1/auth/refresh", requestContext: { http: { method: "OPTIONS" } } });
  assert.equal(preflight.statusCode, 204);
  assert.equal(preflight.headers["access-control-allow-origin"], process.env.WEB_ALLOWED_ORIGIN ?? "http://127.0.0.1:3000");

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
      redirectUri: "https://app.example.com/dashboard",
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
    assert.equal((await handler(upload)).statusCode,412);
    await handler(event("POST","/api/v1/preferences",{version:1,ai:false,voice:true}));
    const result = await handler(upload);
    assert.equal(result.statusCode, 200, result.body);
    assert.equal(JSON.parse(result.body).text, "첫째 분유 120");
    assert.equal(upstream.url, "https://api.openai.com/v1/audio/transcriptions");
    assert.match(upstream.init.body.get("prompt"), /분유/);
    assert.equal(upstream.init.headers.Authorization, "Bearer test-secret-key");
    assert.equal(result.body.includes("test-secret-key"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
