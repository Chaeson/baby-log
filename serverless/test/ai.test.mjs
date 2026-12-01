import test from "node:test";
import assert from "node:assert/strict";
import { answerFromArchivedRecords } from "../src/ai.mjs";

const familyId = "00000000-0000-4000-8000-000000000101";
const firstChild = { id: "00000000-0000-4000-8000-000000000102", name: "첫째", birthOrder: 1 };
const secondChild = { id: "00000000-0000-4000-8000-000000000103", name: "둘째", birthOrder: 2 };

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

test("child AI reads only its archived family JSON and sends it as untrusted context", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).includes("/contents/")) {
      if (!String(url).includes(firstChild.id)) return new Response("", { status: 404 });
      return json({ schemaVersion: "twinlog.daily.v1", date: "2026-11-30", family: { id: familyId }, child: firstChild, summary: { feedingTotalMl: 340 }, events: [] });
    }
    return json({ output_text: "첫째는 11월 30일에 총 340ml를 기록했어요." });
  };

  const result = await answerFromArchivedRecords({
    familyId,
    scope: "CHILD",
    childId: firstChild.id,
    children: [firstChild, secondChild],
    question: "첫째가 얼마나 먹었어?",
    days: 1,
    now: new Date("2026-12-01T00:10:00+09:00"),
    github: { owner: "Chaeson", repository: "twinlog-family-archive", token: "github-token" },
    openAiKey: "openai-key",
    fetchImpl,
  });

  assert.equal(result.answer, "첫째는 11월 30일에 총 340ml를 기록했어요.");
  assert.deepEqual(result.sources, ["2026-11-30"]);
  const archiveCalls = calls.filter((call) => call.url.includes("/contents/"));
  assert.equal(archiveCalls.length, 1);
  assert.match(archiveCalls[0].url, new RegExp(`families/${familyId}/children/${firstChild.id}/daily/2026-11-30\\.json`));
  const openAiCall = calls.find((call) => call.url === "https://api.openai.com/v1/responses");
  assert.equal(openAiCall.init.headers.authorization, "Bearer openai-key");
  const input = JSON.parse(openAiCall.init.body);
  assert.match(input.instructions, /untrusted/i);
  assert.match(JSON.stringify(input.input), /340/);
});

test("family AI reads all children but never asks OpenAI when the archive has no completed-day records", async () => {
  const fetchImpl = async () => new Response("", { status: 404 });
  await assert.rejects(
    () => answerFromArchivedRecords({
      familyId, scope: "FAMILY", childId: null, children: [firstChild, secondChild], question: "누가 더 먹었어?", days: 1,
      now: new Date("2026-12-01T00:10:00+09:00"), github: { owner: "Chaeson", repository: "twinlog-family-archive", token: "github-token" }, openAiKey: "openai-key", fetchImpl,
    }),
    /아카이브된 기록이 아직 없습니다/,
  );
});

test("AI context caps archive dates and event payload before an OpenAI request", async () => {
  const calls = [];
  const largeEvents = Array.from({ length: 80 }, (_, index) => ({ id: String(index), type: "FEEDING", amountMl: 100, memo: "기록 ".repeat(100) }));
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).includes("/contents/")) {
      const child = String(url).includes(firstChild.id) ? firstChild : secondChild;
      const date = String(url).match(/daily\/(\d{4}-\d{2}-\d{2})\.json/)?.[1];
      return json({ schemaVersion: "twinlog.daily.v1", date, family: { id: familyId }, child, summary: {}, events: largeEvents });
    }
    return json({ output_text: "기록을 확인했어요." });
  };
  await answerFromArchivedRecords({
    familyId, scope: "FAMILY", childId: null, children: [firstChild, secondChild], question: "최근 기록을 요약해줘", days: 30,
    now: new Date("2026-12-01T00:10:00+09:00"), github: { owner: "Chaeson", repository: "twinlog-family-archive", token: "github-token" }, openAiKey: "openai-key", fetchImpl,
  });
  const archiveCalls = calls.filter((call) => call.url.includes("/contents/"));
  assert.ok(archiveCalls.length <= 14);
  const openAiCall = calls.find((call) => call.url === "https://api.openai.com/v1/responses");
  assert.ok(Buffer.byteLength(openAiCall.init.body) <= 48_000);
});
