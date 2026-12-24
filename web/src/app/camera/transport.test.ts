import { afterEach, expect, it, vi } from "vitest";
import { cameraRequest, candidateQueue } from "./transport";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("retries a rejected join without changing the selected camera", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn().mockResolvedValueOnce(new Response(null, {status:429}))
    .mockResolvedValueOnce(Response.json({viewerId:"viewer"}));
  vi.stubGlobal("fetch", fetcher);
  const result = cameraRequest("/families/f/cameras/join", {method:"POST",body:'{"sessionId":"s"}'});
  await vi.advanceTimersByTimeAsync(1000);
  expect(await result).toEqual({viewerId:"viewer"});
  expect(fetcher.mock.calls.map(call => call[1].body)).toEqual(['{"sessionId":"s"}','{"sessionId":"s"}']);
});

it.each([403, 409, 429, 500])("limits attempts on status %i", async status => {
  vi.useFakeTimers();
  const fetcher = vi.fn(async () => new Response(null,{status}));
  vi.stubGlobal("fetch", fetcher);
  const result = expect(cameraRequest("/families/f/cameras/s?side=VIEWER")).rejects.toMatchObject({status});
  await vi.runAllTimersAsync();
  await result;
  expect(fetcher).toHaveBeenCalledTimes(status === 429 ? 4 : 1);
});

it("spaces out candidates and continues after a failed send", async () => {
  vi.useFakeTimers();
  const queue = candidateQueue();
  const first = expect(queue(async () => {throw Error("offline");})).rejects.toThrow("offline");
  const send = vi.fn(async () => {});
  const second = queue(send);
  await vi.advanceTimersByTimeAsync(179);
  expect(send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await Promise.all([first,second]);
  expect(send).toHaveBeenCalledOnce();
});
