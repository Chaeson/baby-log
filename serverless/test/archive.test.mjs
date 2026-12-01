import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV = "test";
process.env.GITHUB_ARCHIVE_OWNER = "Chaeson";
process.env.GITHUB_ARCHIVE_REPOSITORY = "twinlog-family-archive";
process.env.GITHUB_ARCHIVE_ENABLED = "true";

const { archiveYesterday, buildDailySnapshots, setGithubArchiveTokenForTest } = await import("../src/archive.mjs");
const { store } = await import("../src/store.mjs");

const familyId = "00000000-0000-4000-8000-000000000101";
const firstChildId = "00000000-0000-4000-8000-000000000102";
const secondChildId = "00000000-0000-4000-8000-000000000103";
const familyPk = `FAMILY#${familyId}`;
let items;

beforeEach(() => {
  setGithubArchiveTokenForTest("github-test-token");
  items = [
    { pk: familyPk, sk: "META", entity: "FAMILY", id: familyId, name: "우리 가족" },
    { pk: familyPk, sk: `CHILD#01#${firstChildId}`, entity: "CHILD", id: firstChildId, familyId, name: "첫째", birthOrder: 1, birthDate: "2026-01-01" },
    { pk: familyPk, sk: `CHILD#02#${secondChildId}`, entity: "CHILD", id: secondChildId, familyId, name: "둘째", birthOrder: 2, birthDate: "2026-01-01" },
    { pk: familyPk, sk: "EVENT#2026-11-30T01:00:00.000Z#a", entity: "EVENT", eventType: "FEEDING", id: "a", childId: firstChildId, childName: "첫째", occurredAt: "2026-11-30T01:00:00.000Z", amountMl: 120, burped: true, memo: "잘 먹음" },
    { pk: familyPk, sk: "EVENT#2026-11-30T02:00:00.000Z#b", entity: "EVENT", eventType: "DIAPER", id: "b", childId: secondChildId, childName: "둘째", occurredAt: "2026-11-30T02:00:00.000Z", diaperType: "BOTH", memo: null },
    { pk: familyPk, sk: "EVENT#2026-11-29T14:30:00.000Z#c", entity: "EVENT", eventType: "SLEEP", id: "c", childId: firstChildId, childName: "첫째", occurredAt: "2026-11-29T14:30:00.000Z", startedAt: "2026-11-29T14:30:00.000Z", endedAt: "2026-11-30T03:00:00.000Z", memo: null },
    { pk: familyPk, sk: "USER#secret", entity: "USER", authSubject: "must-not-export" },
  ];
  store.scan = async () => structuredClone(items);
  store.query = async (pk, { prefix } = {}) => structuredClone(items.filter((item) => item.pk === pk && (!prefix || item.sk.startsWith(prefix))));
});

test("buildDailySnapshots produces child-scoped AI reference data without account internals", async () => {
  const snapshots = await buildDailySnapshots("2026-11-30");

  assert.equal(snapshots.length, 3);
  const first = snapshots.find((snapshot) => snapshot.path.includes(firstChildId));
  assert.deepEqual(first.path, `families/${familyId}/children/${firstChildId}/daily/2026-11-30.json`);
  assert.equal(first.document.schemaVersion, "twinlog.daily.v1");
  assert.equal(first.document.child.id, firstChildId);
  assert.equal(first.document.events.length, 2);
  assert.equal(first.document.summary.feedingTotalMl, 120);
  assert.equal(JSON.stringify(first.document).includes("must-not-export"), false);

  const manifest = snapshots.find((snapshot) => snapshot.path === `families/${familyId}/daily/2026-11-30.json`);
  assert.deepEqual(manifest.document.childArchives, [
    `children/${firstChildId}/daily/2026-11-30.json`,
    `children/${secondChildId}/daily/2026-11-30.json`,
  ]);
});

test("archiveYesterday writes a daily manifest and one JSON file per child to the private GitHub repository", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (init.method === "GET") return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    return new Response(JSON.stringify({ content: { sha: "new-sha" } }), { status: 201 });
  };
  try {
    const result = await archiveYesterday(new Date("2026-12-01T00:10:00+09:00"));
    assert.deepEqual(result, { archivedDate: "2026-11-30", filesWritten: 3 });
    const puts = calls.filter((call) => call.init.method === "PUT");
    assert.equal(puts.length, 3);
    assert.ok(puts.every((call) => call.url.startsWith("https://api.github.com/repos/Chaeson/twinlog-family-archive/contents/families/")));
    assert.ok(puts.every((call) => call.init.headers.authorization === "Bearer github-test-token"));
    const written = JSON.parse(puts[0].init.body);
    assert.equal(written.message, "archive: 2026-11-30 daily family snapshot");
    assert.ok(typeof written.content === "string" && written.content.length > 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
