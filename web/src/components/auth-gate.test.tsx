import { act, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { AuthGate } from "./auth-gate";

const { prepareLoginUrl, restoreLogin, isNativeApp, forgetIdToken, cache } = vi.hoisted(() => ({
  prepareLoginUrl: vi.fn(),
  restoreLogin: vi.fn(),
  isNativeApp: vi.fn(),
  forgetIdToken: vi.fn(),
  cache: {
    clearCachedWorkspace: vi.fn(),
    discardPreloadedWorkspace: vi.fn(),
    preloadWorkspace: vi.fn(),
    readCachedWorkspace: vi.fn(),
    savedFamilyId: vi.fn(),
  },
}));

vi.mock("@/lib/api", () => ({
  API_BASE_URL: "https://api.example.com",
  FAMILY_STORAGE_KEY: "twinlog:family:v1",
}));

vi.mock("@/lib/workspace-cache", () => cache);

vi.mock("@/lib/auth", () => ({
  authHeaders: () => ({ Authorization: "Bearer id-token" }),
  finishLogin: vi.fn().mockResolvedValue(undefined),
  forgetIdToken,
  isNativeApp,
  isNativeAuthCallback: vi.fn().mockResolvedValue(false),
  logout: vi.fn(),
  openLoginUrl: vi.fn(),
  prepareLoginUrl,
  restoreLogin,
}));

const FAMILY_ID = "12345678-1234-1234-1234-123456789012";
const SESSION_URL = "https://api.example.com/api/v1/session";
const CONFIG_URL = "https://api.example.com/api/v1/session/config";
const fetcher = vi.fn();
const answer = (status: number, body: unknown = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const requestedUrls = () => fetcher.mock.calls.map(([url]) => url);

beforeEach(() => {
  mounts.mockReset();
  prepareLoginUrl.mockReset().mockResolvedValue("https://auth.example.com/oauth2/authorize?client_id=client-id");
  restoreLogin.mockReset().mockResolvedValue(false);
  isNativeApp.mockReset().mockResolvedValue(false);
  forgetIdToken.mockReset();
  Object.values(cache).forEach(mock => mock.mockReset());
  cache.savedFamilyId.mockReturnValue(null);
  cache.readCachedWorkspace.mockReturnValue(null);
  fetcher.mockReset().mockImplementation(async (url: string) =>
    url === CONFIG_URL ? answer(200, { authenticationRequired: true }) : answer(200, { familyId: FAMILY_ID }));
  vi.stubGlobal("fetch", fetcher);
});

const mounts = vi.fn();
function Protected() {
  useEffect(() => { mounts(); }, []);
  return <p>보호된 화면</p>;
}

it("renders Cognito login as a normal external link", async () => {
  render(<AuthGate><p>보호된 화면</p></AuthGate>);

  const link = await screen.findByRole("link", { name: "로그인하고 시작하기" });

  expect(link).toHaveAttribute("href", "https://auth.example.com/oauth2/authorize?client_id=client-id");
  expect(prepareLoginUrl).toHaveBeenCalledOnce();
});

it("opens without a login when the server does not require one", async () => {
  fetcher.mockResolvedValue(answer(200, { authenticationRequired: false }));

  render(<AuthGate><p>보호된 화면</p></AuthGate>);

  expect(await screen.findByText("보호된 화면")).toBeInTheDocument();
});

it("confirms a saved login without first asking for the sign-in settings", async () => {
  restoreLogin.mockResolvedValue(true);

  render(<AuthGate><p>보호된 화면</p></AuthGate>);

  expect(await screen.findByText("보호된 화면")).toBeInTheDocument();
  expect(requestedUrls()).toEqual([SESSION_URL]);
  expect(localStorage.getItem("twinlog:family:v1")).toBe(FAMILY_ID);
});

it("starts loading the family records while the session is still being confirmed", async () => {
  restoreLogin.mockResolvedValue(true);
  cache.savedFamilyId.mockReturnValue(FAMILY_ID);
  let finishSession!: (value: unknown) => void;
  fetcher.mockReturnValue(new Promise(resolve => { finishSession = resolve; }));

  render(<AuthGate><p>보호된 화면</p></AuthGate>);

  await waitFor(() => expect(cache.preloadWorkspace).toHaveBeenCalledWith(FAMILY_ID));
  expect(screen.queryByText("보호된 화면")).not.toBeInTheDocument();
  finishSession(answer(200, { familyId: FAMILY_ID }));
  expect(await screen.findByText("보호된 화면")).toBeInTheDocument();
  expect(cache.discardPreloadedWorkspace).not.toHaveBeenCalled();
});

it("shows the saved dashboard before the session answer arrives", async () => {
  restoreLogin.mockResolvedValue(true);
  cache.savedFamilyId.mockReturnValue(FAMILY_ID);
  cache.readCachedWorkspace.mockReturnValue({ family: { id: FAMILY_ID } });
  fetcher.mockReturnValue(new Promise(() => undefined));

  render(<AuthGate><p>보호된 화면</p></AuthGate>);

  expect(await screen.findByText("보호된 화면")).toBeInTheDocument();
});

it.each([
  ["cannot reach the server", () => fetcher.mockRejectedValue(new TypeError("Failed to fetch"))],
  ["answers with a server error", () => fetcher.mockResolvedValue(answer(503))],
])("keeps the saved dashboard and its running load when the session check %s", async (_case, arrange) => {
  restoreLogin.mockResolvedValue(true);
  cache.savedFamilyId.mockReturnValue(FAMILY_ID);
  cache.readCachedWorkspace.mockReturnValue({ family: { id: FAMILY_ID } });
  arrange();

  render(<AuthGate><p>보호된 화면</p></AuthGate>);

  expect(await screen.findByText("보호된 화면")).toBeInTheDocument();
  await waitFor(() => expect(fetcher).toHaveBeenCalled());
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByText("보호된 화면")).toBeInTheDocument();
  expect(cache.discardPreloadedWorkspace).not.toHaveBeenCalled();
  expect(cache.clearCachedWorkspace).not.toHaveBeenCalled();
});

it("offers a retry instead of waiting forever when the session check fails", async () => {
  restoreLogin.mockResolvedValue(true);
  cache.savedFamilyId.mockReturnValue(FAMILY_ID);
  fetcher.mockRejectedValue(new DOMException("The operation was aborted.", "AbortError"));

  render(<AuthGate><p>보호된 화면</p></AuthGate>);

  expect(await screen.findByText("서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "다시 시도" })).toBeInTheDocument();
  expect(cache.discardPreloadedWorkspace).toHaveBeenCalled();
});

it("keeps the login and offers a retry when the renewal cannot reach the server", async () => {
  restoreLogin.mockRejectedValue(new Error("서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요."));

  render(<AuthGate><p>보호된 화면</p></AuthGate>);

  expect(await screen.findByRole("button", { name: "다시 시도" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "로그인하고 시작하기" })).not.toBeInTheDocument();
});

it("renews a token the server rejects and confirms the session again", async () => {
  restoreLogin.mockResolvedValue(true);
  fetcher.mockResolvedValueOnce(answer(401)).mockResolvedValueOnce(answer(200, { familyId: FAMILY_ID }));

  render(<AuthGate><p>보호된 화면</p></AuthGate>);

  expect(await screen.findByText("보호된 화면")).toBeInTheDocument();
  expect(forgetIdToken).toHaveBeenCalledOnce();
  expect(requestedUrls()).toEqual([SESSION_URL, SESSION_URL]);
});

it("hides the saved dashboard and asks for a login when the session is no longer valid", async () => {
  restoreLogin.mockResolvedValueOnce(true).mockResolvedValue(false);
  cache.savedFamilyId.mockReturnValue(FAMILY_ID);
  cache.readCachedWorkspace.mockReturnValue({ family: { id: FAMILY_ID } });
  fetcher.mockResolvedValue(answer(401));

  render(<AuthGate><p>보호된 화면</p></AuthGate>);

  expect(await screen.findByRole("link", { name: "로그인하고 시작하기" })).toBeInTheDocument();
  expect(screen.queryByText("보호된 화면")).not.toBeInTheDocument();
  expect(cache.clearCachedWorkspace).toHaveBeenCalled();
});

it("removes the saved dashboard for a withdrawn account", async () => {
  restoreLogin.mockResolvedValue(true);
  cache.savedFamilyId.mockReturnValue(FAMILY_ID);
  cache.readCachedWorkspace.mockReturnValue({ family: { id: FAMILY_ID } });
  fetcher.mockResolvedValue(answer(423));

  render(<AuthGate><p>보호된 화면</p></AuthGate>);

  expect(await screen.findByText("이 계정은 이용이 중지됐어요")).toBeInTheDocument();
  expect(screen.queryByText("보호된 화면")).not.toBeInTheDocument();
  expect(cache.clearCachedWorkspace).toHaveBeenCalled();
});

it("drops the early family data when the server reports a different family", async () => {
  restoreLogin.mockResolvedValue(true);
  cache.savedFamilyId.mockReturnValue("previous-family");
  fetcher.mockResolvedValue(answer(200, { familyId: FAMILY_ID }));

  render(<AuthGate><p>보호된 화면</p></AuthGate>);

  expect(await screen.findByText("보호된 화면")).toBeInTheDocument();
  expect(cache.discardPreloadedWorkspace).toHaveBeenCalled();
  expect(cache.clearCachedWorkspace).toHaveBeenCalled();
  expect(localStorage.getItem("twinlog:family:v1")).toBe(FAMILY_ID);
});

it("clears anything saved for an earlier login before offering the login screen", async () => {
  render(<AuthGate><p>보호된 화면</p></AuthGate>);

  await screen.findByRole("link", { name: "로그인하고 시작하기" });

  expect(cache.clearCachedWorkspace).toHaveBeenCalled();
  expect(cache.discardPreloadedWorkspace).toHaveBeenCalled();
});

it("restarts the screens shown early when the server reports a different family", async () => {
  restoreLogin.mockResolvedValue(true);
  cache.savedFamilyId.mockReturnValue("previous-family");
  cache.readCachedWorkspace.mockReturnValue({ family: { id: "previous-family" } });
  let answerSession!: (value: unknown) => void;
  fetcher.mockReturnValue(new Promise(resolve => { answerSession = resolve; }));

  render(<AuthGate><Protected /></AuthGate>);

  await waitFor(() => expect(mounts).toHaveBeenCalledOnce());
  answerSession(answer(200, { familyId: FAMILY_ID }));
  await waitFor(() => expect(mounts).toHaveBeenCalledTimes(2));
  expect(cache.clearCachedWorkspace).toHaveBeenCalled();
});

it("restarts the screens shown early after renewing a token the server rejected", async () => {
  restoreLogin.mockResolvedValue(true);
  cache.savedFamilyId.mockReturnValue(FAMILY_ID);
  cache.readCachedWorkspace.mockReturnValue({ family: { id: FAMILY_ID } });
  let rejectToken!: (value: unknown) => void;
  fetcher.mockReturnValueOnce(new Promise(resolve => { rejectToken = resolve; })).mockResolvedValueOnce(answer(200, { familyId: FAMILY_ID }));

  render(<AuthGate><Protected /></AuthGate>);

  await waitFor(() => expect(mounts).toHaveBeenCalledOnce());
  rejectToken(answer(401));
  await waitFor(() => expect(mounts).toHaveBeenCalledTimes(2));
  expect(cache.clearCachedWorkspace).not.toHaveBeenCalled();
});

it("does not restart the screens when the session simply confirms the saved family", async () => {
  restoreLogin.mockResolvedValue(true);
  cache.savedFamilyId.mockReturnValue(FAMILY_ID);
  cache.readCachedWorkspace.mockReturnValue({ family: { id: FAMILY_ID } });

  render(<AuthGate><Protected /></AuthGate>);

  await waitFor(() => expect(localStorage.getItem("twinlog:family:v1")).toBe(FAMILY_ID));
  await act(async () => { await Promise.resolve(); });
  expect(mounts).toHaveBeenCalledOnce();
});

it("replaces the saved dashboard with a retry screen when a rejected token cannot be renewed", async () => {
  restoreLogin.mockResolvedValueOnce(true).mockRejectedValue(new Error("서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요."));
  cache.savedFamilyId.mockReturnValue(FAMILY_ID);
  cache.readCachedWorkspace.mockReturnValue({ family: { id: FAMILY_ID } });
  fetcher.mockResolvedValue(answer(401));

  render(<AuthGate><p>보호된 화면</p></AuthGate>);

  expect(await screen.findByRole("button", { name: "다시 시도" })).toBeInTheDocument();
  expect(screen.queryByText("보호된 화면")).not.toBeInTheDocument();
});

it("forgets the saved dashboard on logout and on withdrawal", async () => {
  restoreLogin.mockResolvedValue(true);
  cache.savedFamilyId.mockReturnValue(FAMILY_ID);
  render(<AuthGate><p>보호된 화면</p></AuthGate>);
  await screen.findByText("보호된 화면");
  expect(cache.clearCachedWorkspace).not.toHaveBeenCalled();

  act(() => { window.dispatchEvent(new CustomEvent("babylog-withdrawn", { detail: "" })); });
  expect(cache.clearCachedWorkspace).toHaveBeenCalledTimes(1);

  act(() => { window.dispatchEvent(new Event("babylog-logout")); });
  expect(await screen.findByRole("link", { name: "로그인하고 시작하기" })).toBeInTheDocument();
  expect(cache.clearCachedWorkspace.mock.calls.length).toBeGreaterThan(1);
});
