import { afterEach, describe, expect, it, vi } from "vitest";
import { API_REQUEST_TIMEOUT_MS, deleteCareEvent, loadWorkspace, recordCare, request, setupFamily, updateCareEvent } from "./api";
import { dateRange, seoulDate } from "./dates";

afterEach(() => vi.unstubAllGlobals());
describe("care API boundary", () => {
  it("fails a stalled Lambda request before a duplicate write becomes tempting", () => {
    expect(API_REQUEST_TIMEOUT_MS).toBe(15_000);
  });
  it("maps server totals and open sleep ID without mock fallback", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ id: "family", name: "가족" }))
      .mockResolvedValueOnce(Response.json({ familyId: "family", date: "2026-09-07", generatedAt: "2026-09-07T12:00:00Z", children: [{ childId: "child", name: "첫째", birthOrder: 1, feedingTotalMl: 120, feedingCount: 1, peeCount: 0, poopCount: 0, sleepMinutes: 30, currentState: { lastFeeding: null, lastPeeAt: null, lastPoopAt: null, sleep: { status: "SLEEPING", since: "2026-09-07T11:30:00Z", eventId: "sleep" } } }] }))
      .mockResolvedValueOnce(Response.json({ activeCan: null }));
    vi.stubGlobal("fetch", fetcher);
    const result = await loadWorkspace("family");
    expect(result.dashboard.children[0].feeding.totalMl).toBe(120);
    expect(result.dashboard.children[0].currentState.sleep.eventId).toBe("sleep");
    expect(result.dashboard.children[0].sleep.totalMinutes).toBe(30);
    expect(fetcher.mock.calls[0][0]).toBe("/backend/api/v1/families/family");
    expect(fetcher.mock.calls[0][1].cache).toBe("no-store");
  });
  it("posts care types with exact API contracts", async () => {
    const fetcher = vi.fn().mockImplementation(async () => Response.json({ id: "saved" })); vi.stubGlobal("fetch", fetcher);
    await recordCare({ type: "FEEDING", childId: "child", amountMl: 120, occurredAt: "2026-09-07T01:30:00.000Z" });
    expect(fetcher).toHaveBeenLastCalledWith(expect.stringContaining("/events/feedings"), expect.objectContaining({ method: "POST", body: JSON.stringify({ childId: "child", amountMl: 120, occurredAt: "2026-09-07T01:30:00.000Z" }) }));
    await recordCare({ type: "DIAPER", childId: "child", diaperType: "POOP", occurredAt: "2026-09-07T02:30:00.000Z", memo: "보통" });
    expect(fetcher).toHaveBeenLastCalledWith(expect.stringContaining("/events/diapers"), expect.anything());
    await recordCare({ type: "SLEEP_START", childId: "child", startedAt: "2026-09-07T03:00:00.000Z", endedAt: "2026-09-07T04:00:00.000Z" });
    expect(fetcher).toHaveBeenLastCalledWith(expect.stringContaining("/events/sleeps/start"), expect.anything());
    await recordCare({ type: "SLEEP_END", sleepId: "sleep", endedAt: "2026-09-07T04:00:00.000Z" });
    expect(fetcher).toHaveBeenLastCalledWith(expect.stringContaining("/events/sleeps/sleep/end"), expect.objectContaining({ body: JSON.stringify({ endedAt: "2026-09-07T04:00:00.000Z" }) }));
  });
  it("creates family and children in a single request", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ family: { id: "family" }, children: [] })); vi.stubGlobal("fetch", fetcher);
    await setupFamily("가족", [{ name: "첫째", birthOrder: 1 }]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining("/families/setup"), expect.objectContaining({ method: "POST" }));
  });
  it("updates and deletes an existing family care event", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ id: "event", childId: "child" })).mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetcher);
    await updateCareEvent("family", "event", { amountMl: 130, occurredAt: "2026-09-07T01:30:00.000Z" });
    expect(fetcher).toHaveBeenLastCalledWith(expect.stringContaining("/families/family/events/event"), expect.objectContaining({ method: "PATCH" }));
    await deleteCareEvent("family", "event");
    expect(fetcher).toHaveBeenLastCalledWith(expect.stringContaining("/families/family/events/event"), expect.objectContaining({ method: "DELETE" }));
  });
  it("does not silently replace unavailable data", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("unavailable", { status: 503 })));
    await expect(request("/families/missing")).rejects.toMatchObject({ status: 503 });
  });
  it("shows a safe server explanation for an unavailable AI response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ detail: "AI 답변이 완료되지 않았습니다. 질문을 조금 짧게 다시 시도해 주세요" }, { status: 503 })));
    await expect(request("/families/family/ai/answers", { method: "POST", body: "{}" })).rejects.toThrow("질문을 조금 짧게");
  });
  it("does not expose a server detail outside the AI answer route", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ detail: "internal detail" }, { status: 503 })));
    await expect(request("/families/family/events")).rejects.toThrow("서버에서 요청을 처리하지 못했어요");
  });
  it("reports uncertain writes and never retries POST automatically", async () => {
    const fetcher = vi.fn().mockRejectedValue(new TypeError("network")); vi.stubGlobal("fetch", fetcher);
    await expect(recordCare({ type: "SLEEP_START", childId: "child" })).rejects.toThrow("다시 누르기 전에");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("builds Seoul date ranges across month boundaries", () => {
    expect(dateRange("2026-09-01", 1)).toEqual({ from: "2026-08-31T15:00:00.000Z", to: "2026-09-01T15:00:00.000Z" });
    expect(dateRange("2026-09-01", 7).from).toBe("2026-08-25T15:00:00.000Z");
    expect(seoulDate(new Date("2026-08-31T15:00:00Z"))).toBe("2026-09-01");
  });
});
