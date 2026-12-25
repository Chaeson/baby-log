import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceProvider, useWorkspace } from "./workspace";
import { ApiError, FAMILY_STORAGE_KEY, ZONE_ID, loadWorkspace, setupFamily, request } from "@/lib/api";
import { discardPreloadedWorkspace, preloadWorkspace, readCachedWorkspace, saveCachedWorkspace } from "@/lib/workspace-cache";
import DashboardPage from "@/app/dashboard/page";
import { mockDashboard } from "@/features/dashboard/mock-data";
vi.mock("@/lib/api", async (original) => ({ ...await original<typeof import("@/lib/api")>(), loadWorkspace: vi.fn(), setupFamily: vi.fn(), request: vi.fn() }));
const id = "12345678-1234-1234-1234-123456789012";
const workspace = { family: { id, name: "연결된 가족" }, dashboard: mockDashboard, formulaInventory: { activeCan: null } };
function Consumer() {
  const { family, refresh, disconnect } = useWorkspace();
  return <><p>{family.name}</p><button onClick={() => void refresh()}>갱신</button><button onClick={disconnect}>연결 해제</button></>;
}
const today = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE_ID }).format(new Date());
const savedToday = { ...workspace, family: { id, name: "저장된 가족" }, dashboard: { ...mockDashboard, date: today } };
beforeEach(() => { localStorage.clear(); discardPreloadedWorkspace(); vi.mocked(loadWorkspace).mockReset().mockResolvedValue(workspace); vi.mocked(setupFamily).mockReset(); });
describe("family workspace", () => {
  it("updates both dashboard tables after saving and manually refreshing without navigation", async () => {
    localStorage.setItem(FAMILY_STORAGE_KEY, id);
    vi.mocked(request).mockResolvedValue({ saved: true });
    render(<WorkspaceProvider><DashboardPage /></WorkspaceProvider>);
    await screen.findByRole("row", { name: "분유 620ml 580ml" });
    await waitFor(() => expect(loadWorkspace).toHaveBeenCalledTimes(2));
    const updated = structuredClone(workspace);
    updated.dashboard.children[0].feeding.totalMl = 740;
    updated.dashboard.children[0].currentState.lastFeeding = { amountMl: 120, occurredAt: new Date().toISOString() };
    vi.mocked(loadWorkspace).mockResolvedValue(updated);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "첫째 분유 기록" }));
    await user.click(screen.getByRole("button", { name: "120ml 선택" }));
    await user.click(screen.getByRole("button", { name: "기록하기" }));
    expect(await screen.findByRole("row", { name: "분유 740ml 580ml" })).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /마지막 분유.*120ml/ })).toBeInTheDocument();
    const latest = structuredClone(updated);
    latest.dashboard.children[0].feeding.totalMl = 890;
    latest.dashboard.children[0].currentState.lastFeeding!.amountMl = 150;
    vi.mocked(loadWorkspace).mockResolvedValue(latest);
    await user.click(screen.getByRole("button", { name: "새로고침" }));
    expect(await screen.findByRole("row", { name: "분유 890ml 580ml" })).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /마지막 분유.*150ml/ })).toBeInTheDocument();
  });
  it("starts a family without registering children by default", async () => {
    vi.mocked(setupFamily).mockResolvedValue({ family: workspace.family, children: [] });
    render(<WorkspaceProvider><Consumer /></WorkspaceProvider>);
    const submit = await screen.findByRole("button", { name: "가족 등록하고 시작" });
    expect(setupFamily).not.toHaveBeenCalled();
    await userEvent.setup().click(submit);
    expect(await screen.findByText("연결된 가족")).toBeInTheDocument();
    expect(setupFamily).toHaveBeenCalledWith("우리 가족", []);
    expect(localStorage.getItem(FAMILY_STORAGE_KEY)).toBe(id);
  });
  it("restores a family, refreshes it and disconnects without deleting records", async () => {
    localStorage.setItem(FAMILY_STORAGE_KEY, id);
    render(<WorkspaceProvider><Consumer /></WorkspaceProvider>);
    expect(await screen.findByText("연결된 가족")).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "갱신" }));
    await waitFor(() => expect(loadWorkspace).toHaveBeenCalledTimes(2));
    await user.click(screen.getByRole("button", { name: "연결 해제" }));
    expect(await screen.findByText("우리 가족의 첫 기록")).toBeInTheDocument();
    expect(localStorage.getItem(FAMILY_STORAGE_KEY)).toBeNull();
    expect(setupFamily).not.toHaveBeenCalled();
  });
  it("can connect an existing family without creating another", async () => {
    render(<WorkspaceProvider><Consumer /></WorkspaceProvider>);
    const input = await screen.findByRole("textbox", { name: "가족 ID" });
    const user = userEvent.setup(); await user.type(input, id);
    await user.click(screen.getByRole("button", { name: "기존 가족 연결" }));
    expect(await screen.findByText("연결된 가족")).toBeInTheDocument();
    expect(setupFamily).not.toHaveBeenCalled();
  });
  it("allows removing the last optional child and shows registration errors", async () => {
    vi.mocked(setupFamily).mockRejectedValue(new Error("등록 오류"));
    render(<WorkspaceProvider><Consumer /></WorkspaceProvider>);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "아이 추가" }));
    await user.type(screen.getByRole("textbox", { name: "1번째 아이 이름" }), "하늘");
    await user.click(screen.getByRole("button", { name: "마지막 아이 제외" }));
    await user.click(screen.getByRole("button", { name: "가족 등록하고 시작" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("등록 오류");
  });
  it("keeps the newly created family ID when a follow-up read fails", async () => {
    vi.mocked(setupFamily).mockResolvedValue({ family: workspace.family, children: [] });
    vi.mocked(loadWorkspace).mockRejectedValueOnce(new ApiError("연결 오류", 0));
    render(<WorkspaceProvider><Consumer /></WorkspaceProvider>);
    await userEvent.setup().click(await screen.findByRole("button", { name: "가족 등록하고 시작" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("연결 오류");
    expect(screen.getByRole("textbox", { name: "가족 ID" })).toHaveValue(id);
    expect(localStorage.getItem(FAMILY_STORAGE_KEY)).toBe(id);
    await userEvent.setup().click(screen.getByRole("button", { name: "기존 가족 연결" }));
    expect(await screen.findByText("연결된 가족")).toBeInTheDocument();
    expect(setupFamily).toHaveBeenCalledTimes(1);
  });
  it("does not restore a disconnected family from a delayed refresh", async () => {
    localStorage.setItem(FAMILY_STORAGE_KEY, id);
    render(<WorkspaceProvider><Consumer /></WorkspaceProvider>);
    await screen.findByText("연결된 가족");
    let finish!: (value: typeof workspace) => void;
    vi.mocked(loadWorkspace).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await userEvent.setup().click(screen.getByRole("button", { name: "갱신" }));
    await userEvent.setup().click(screen.getByRole("button", { name: "연결 해제" }));
    await act(async () => finish(workspace));
    expect(screen.queryByText("연결된 가족")).not.toBeInTheDocument();
  });
  it("shows the dashboard saved today at once and replaces it with the current records", async () => {
    localStorage.setItem(FAMILY_STORAGE_KEY, id);
    saveCachedWorkspace(savedToday);
    let finish!: (value: typeof workspace) => void;
    vi.mocked(loadWorkspace).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    render(<WorkspaceProvider><Consumer /></WorkspaceProvider>);
    expect(await screen.findByText("저장된 가족")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("최신 기록을 확인하고 있어요");
    await act(async () => finish(workspace));
    expect(await screen.findByText("연결된 가족")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
  it("lets the first load finish before a refresh requested while the saved dashboard is shown", async () => {
    localStorage.setItem(FAMILY_STORAGE_KEY, id);
    saveCachedWorkspace(savedToday);
    let finish!: (value: typeof workspace) => void;
    vi.mocked(loadWorkspace).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const latest = { ...workspace, family: { id, name: "최신 가족" } };
    vi.mocked(loadWorkspace).mockResolvedValueOnce(latest);
    render(<WorkspaceProvider><Consumer /></WorkspaceProvider>);
    await userEvent.setup().click(await screen.findByRole("button", { name: "갱신" }));
    expect(loadWorkspace).toHaveBeenCalledOnce();
    await act(async () => finish(workspace));
    expect(await screen.findByText("최신 가족")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(loadWorkspace).toHaveBeenCalledTimes(2);
  });
  it("keeps the saved dashboard with a notice when the current records cannot be loaded", async () => {
    localStorage.setItem(FAMILY_STORAGE_KEY, id);
    saveCachedWorkspace(savedToday);
    vi.mocked(loadWorkspace).mockRejectedValueOnce(new ApiError("연결 오류", 0));
    render(<WorkspaceProvider><Consumer /></WorkspaceProvider>);
    expect(await screen.findByRole("alert")).toHaveTextContent("연결 오류");
    expect(screen.getByText("저장된 가족")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
  it("removes the saved dashboard when the guardian no longer has access to the family", async () => {
    localStorage.setItem(FAMILY_STORAGE_KEY, id);
    saveCachedWorkspace(savedToday);
    vi.mocked(loadWorkspace).mockRejectedValueOnce(new ApiError("권한 없음", 403));
    render(<WorkspaceProvider><Consumer /></WorkspaceProvider>);
    expect(await screen.findByText("우리 가족의 첫 기록")).toBeInTheDocument();
    expect(screen.queryByText("저장된 가족")).not.toBeInTheDocument();
    expect(readCachedWorkspace(id)).toBeNull();
  });
  it("uses the records preloaded during the login check instead of requesting them again", async () => {
    localStorage.setItem(FAMILY_STORAGE_KEY, id);
    preloadWorkspace(id);
    render(<WorkspaceProvider><Consumer /></WorkspaceProvider>);
    expect(await screen.findByText("연결된 가족")).toBeInTheDocument();
    expect(loadWorkspace).toHaveBeenCalledOnce();
  });
  it("saves loaded records for the next launch and forgets them on disconnect", async () => {
    localStorage.setItem(FAMILY_STORAGE_KEY, id);
    vi.mocked(loadWorkspace).mockResolvedValue(savedToday);
    render(<WorkspaceProvider><Consumer /></WorkspaceProvider>);
    await screen.findByText("저장된 가족");
    expect(readCachedWorkspace(id)).toEqual(savedToday);
    await userEvent.setup().click(screen.getByRole("button", { name: "연결 해제" }));
    expect(readCachedWorkspace(id)).toBeNull();
  });
});
