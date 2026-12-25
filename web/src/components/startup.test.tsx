import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { AuthGate } from "./auth-gate";
import { WorkspaceProvider, useWorkspace } from "./workspace";
import { FAMILY_STORAGE_KEY, ZONE_ID, loadWorkspace } from "@/lib/api";
import { discardPreloadedWorkspace, readCachedWorkspace, saveCachedWorkspace } from "@/lib/workspace-cache";
import { mockDashboard } from "@/features/dashboard/mock-data";

// The gate and the provider run together here with the real saved-dashboard store,
// so the handoff of the early family load between them is covered end to end.
const { restoreLogin } = vi.hoisted(() => ({ restoreLogin: vi.fn() }));
vi.mock("@/lib/api", async (original) => ({ ...await original<typeof import("@/lib/api")>(), loadWorkspace: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  authHeaders: () => ({ Authorization: "Bearer id-token" }),
  finishLogin: vi.fn().mockResolvedValue(undefined),
  forgetIdToken: vi.fn(),
  isNativeApp: vi.fn().mockResolvedValue(false),
  isNativeAuthCallback: vi.fn().mockResolvedValue(false),
  logout: vi.fn(),
  openLoginUrl: vi.fn(),
  prepareLoginUrl: vi.fn().mockResolvedValue("https://auth.example.com/login"),
  restoreLogin,
}));

const id = "12345678-1234-1234-1234-123456789012";
const otherId = "87654321-4321-4321-4321-210987654321";
const today = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE_ID }).format(new Date());
const workspaceOf = (familyId: string, name: string) => ({
  family: { id: familyId, name }, dashboard: { ...mockDashboard, date: today }, formulaInventory: { activeCan: null },
});
const fetcher = vi.fn();
const session = (familyId: string | null) => ({ ok: true, status: 200, json: async () => ({ familyId }) });
function FamilyName() { return <p>{useWorkspace().family.name}</p>; }
const renderApp = () => render(<AuthGate><WorkspaceProvider><FamilyName /></WorkspaceProvider></AuthGate>);

beforeEach(() => {
  discardPreloadedWorkspace();
  restoreLogin.mockReset().mockResolvedValue(true);
  vi.mocked(loadWorkspace).mockReset().mockImplementation(async (familyId) => workspaceOf(familyId, "최신 가족"));
  fetcher.mockReset().mockResolvedValue(session(id));
  vi.stubGlobal("fetch", fetcher);
});

it("loads the family once when the login check and the family requests run together", async () => {
  localStorage.setItem(FAMILY_STORAGE_KEY, id);

  renderApp();

  expect(await screen.findByText("최신 가족")).toBeInTheDocument();
  expect(loadWorkspace).toHaveBeenCalledOnce();
  expect(readCachedWorkspace(id)?.family.name).toBe("최신 가족");
});

it("shows the saved dashboard before the session answers and then the current records", async () => {
  localStorage.setItem(FAMILY_STORAGE_KEY, id);
  saveCachedWorkspace(workspaceOf(id, "저장된 가족"));
  let answerSession!: (value: unknown) => void;
  fetcher.mockReturnValue(new Promise(resolve => { answerSession = resolve; }));
  let finishLoad!: (value: ReturnType<typeof workspaceOf>) => void;
  vi.mocked(loadWorkspace).mockReturnValue(new Promise(resolve => { finishLoad = resolve; }));

  renderApp();

  expect(await screen.findByText("저장된 가족")).toBeInTheDocument();
  answerSession(session(id));
  finishLoad(workspaceOf(id, "최신 가족"));
  expect(await screen.findByText("최신 가족")).toBeInTheDocument();
  expect(loadWorkspace).toHaveBeenCalledOnce();
});

it("replaces a saved dashboard of another family once the session names the current one", async () => {
  localStorage.setItem(FAMILY_STORAGE_KEY, otherId);
  saveCachedWorkspace(workspaceOf(otherId, "이전 가족"));
  vi.mocked(loadWorkspace).mockImplementation(async (familyId) => workspaceOf(familyId, familyId === id ? "현재 가족" : "이전 가족"));

  renderApp();

  expect(await screen.findByText("현재 가족")).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText("이전 가족")).not.toBeInTheDocument());
  expect(localStorage.getItem(FAMILY_STORAGE_KEY)).toBe(id);
  expect(readCachedWorkspace(otherId)).toBeNull();
});

it("shows nothing saved for an earlier login to whoever signs in next", async () => {
  localStorage.setItem(FAMILY_STORAGE_KEY, otherId);
  saveCachedWorkspace(workspaceOf(otherId, "이전 가족"));
  restoreLogin.mockResolvedValue(false);
  fetcher.mockResolvedValue({ ok: true, status: 200, json: async () => ({ authenticationRequired: true }) });

  renderApp();

  expect(await screen.findByRole("link", { name: "로그인하고 시작하기" })).toBeInTheDocument();
  expect(screen.queryByText("이전 가족")).not.toBeInTheDocument();
  expect(readCachedWorkspace(otherId)).toBeNull();
});
