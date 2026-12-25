import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { DashboardSnapshot } from "@/lib/dashboard";
import { QuickRecord } from "./quick-record";

const { take, request, setChildren } = vi.hoisted(() => ({ take: vi.fn(), request: vi.fn(), setChildren: vi.fn() }));
vi.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform: () => "ios", isPluginAvailable: () => true },
  registerPlugin: () => ({ take, setChildren, addListener: async () => ({ remove: vi.fn() }) }),
}));
vi.mock("@/lib/api", () => ({ request }));
const babies = [
  { childId: "a", name: "하늘", sleep: { isSleeping: false }, currentState: { lastFeeding: { amountMl: 110, occurredAt: "2026-08-31T10:40:00Z" } } },
  { childId: "b", name: "바다", sleep: { isSleeping: true }, currentState: { lastFeeding: null } },
] as DashboardSnapshot["children"];
beforeEach(() => {
  vi.resetAllMocks();
  setChildren.mockResolvedValue(undefined);
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
});
function open(kind: string, amount?: number, refresh = vi.fn(), childId?: string) {
  take.mockResolvedValueOnce({ kind, amount, childId });
  return render(<QuickRecord familyId="family" babies={babies} refresh={refresh} />);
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
it("saves the amount each child drank last time when none is typed", async () => {
  open("feeding");
  const child = await screen.findByText("하늘 · 분유 110ml");
  expect(screen.getByText("분유량을 비워 두면 이전에 먹은 양으로 저장해요.")).toBeInTheDocument();
  expect(screen.getByText("바다 · 분유")).toBeDisabled();
  fireEvent.click(child);
  await screen.findByRole("status");
  expect(JSON.parse(request.mock.calls[0][1].body).events).toEqual([{ childId: "a", type: "FEEDING", amountMl: 110 }]);
});
it("lets a typed amount replace the previous one for whoever is tapped", async () => {
  open("feeding");
  fireEvent.change(await screen.findByRole("textbox"), { target: { value: "140" } });
  expect(screen.getByText("하늘 · 분유 140ml")).toBeEnabled();
  fireEvent.click(screen.getByText("바다 · 분유 140ml"));
  await screen.findByRole("status");
  expect(JSON.parse(request.mock.calls[0][1].body).events).toEqual([{ childId: "b", type: "FEEDING", amountMl: 140 }]);
});
it("asks for an amount when the only child offered has no earlier feeding", async () => {
  open("feeding", undefined, vi.fn(), "b");
  expect(await screen.findByText("이전 분유 기록이 없어요. 분유량을 입력해 주세요.")).toBeInTheDocument();
  fireEvent.click(screen.getByText("바다 · 분유"));
  expect(request).not.toHaveBeenCalled();
});
it("offers only the child a widget was set up for and keeps that child across record kinds", async () => {
  open("feeding", undefined, vi.fn(), "a");
  expect(await screen.findByRole("heading", { name: "하늘 빠른 기록" })).toBeInTheDocument();
  expect(screen.getByRole("textbox")).toHaveAttribute("placeholder", "이전 110ml");
  expect(screen.queryByText(/바다/)).toBeNull();
  fireEvent.click(screen.getByText("소변"));
  expect(screen.queryByText(/바다/)).toBeNull();
  fireEvent.click(screen.getByText("하늘 · 소변"));
  await screen.findByRole("status");
  expect(JSON.parse(request.mock.calls[0][1].body).events).toEqual([{ childId: "a", type: "PEE" }]);
});
it("offers every child when the widget's child is not in this family", async () => {
  open("pee", undefined, vi.fn(), "someone-else");
  expect(await screen.findByText("하늘 · 소변")).toBeInTheDocument();
  expect(screen.getByText("바다 · 소변")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "빠른 기록" })).toBeInTheDocument();
});
it("shares only child names and IDs with the widget and withdraws them on leaving", async () => {
  const view = open("choose");
  await screen.findByText("분유");
  expect(setChildren).toHaveBeenCalledWith({ children: [{ id: "a", name: "하늘" }, { id: "b", name: "바다" }] });
  view.unmount();
  expect(setChildren).toHaveBeenLastCalledWith({ children: [] });
});
