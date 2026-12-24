import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { DashboardSnapshot } from "@/lib/dashboard";
import { QuickRecord } from "./quick-record";

const { take, request } = vi.hoisted(() => ({ take: vi.fn(), request: vi.fn() }));
vi.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform: () => "ios", isPluginAvailable: () => true },
  registerPlugin: () => ({ take, addListener: async () => ({ remove: vi.fn() }) }),
}));
vi.mock("@/lib/api", () => ({ request }));
const babies = [
  { childId: "a", name: "하늘", sleep: { isSleeping: false } },
  { childId: "b", name: "바다", sleep: { isSleeping: true } },
] as DashboardSnapshot["children"];
beforeEach(() => {
  vi.resetAllMocks();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
});
function open(kind: string, amount?: number, refresh = vi.fn()) {
  take.mockResolvedValueOnce({ kind, amount });
  render(<QuickRecord familyId="family" babies={babies} refresh={refresh} />);
}
it("requires child selection and saves the preset amount only once", async () => {
  open("feeding", 120);
  const child = await screen.findByText("바다 · 분유 120ml");
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(child);
  fireEvent.click(child);
  await screen.findByRole("status");
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toBe("/families/family/care-batches");
  expect(JSON.parse(request.mock.calls[0][1].body).events).toEqual([{ childId: "b", type: "FEEDING", amountMl: 120 }]);
});
it("rejects an invalid amount and reuses the request ID after a network failure", async () => {
  open("choose");
  fireEvent.click(await screen.findByText("분유"));
  const input = screen.getByRole("textbox");
  fireEvent.change(input, { target: { value: "2001" } });
  expect(screen.getByText("하늘 · 분유")).toBeDisabled();
  fireEvent.change(input, { target: { value: "90" } });
  request.mockRejectedValueOnce(new Error("연결 오류"));
  fireEvent.click(screen.getByText("하늘 · 분유 90ml"));
  await screen.findByText("연결 오류");
  fireEvent.click(screen.getByText("하늘 · 분유 90ml"));
  await screen.findByRole("status");
  expect(request.mock.calls[0][1].body).toBe(request.mock.calls[1][1].body);
});
it.each([["sleep","하늘 · 수면 시작","SLEEP_START"],["sleep","바다 · 수면 종료","SLEEP_END"],["poop","하늘 · 대변 + 소변","POOP"],["pee","바다 · 소변","PEE"]])("opens %s and records %s despite reload failure", async (kind, label, type) => {
  open(kind, undefined, vi.fn().mockRejectedValue(new Error()));
  fireEvent.click(await screen.findByText(label));
  await screen.findByRole("alert");
  expect(screen.getByRole("status")).toHaveTextContent("저장했어요");
  expect(JSON.parse(request.mock.calls[0][1].body).events[0].type).toBe(type);
  expect(screen.queryByText(label)).toBeNull();
});
