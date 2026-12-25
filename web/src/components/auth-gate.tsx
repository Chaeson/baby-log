"use client";

import { Fragment, useEffect, useState, type ReactNode } from "react";
import { WithdrawalReceipt, WithdrawalStatus } from "./withdrawal";
import { PolicyLink } from "./support";
import { API_BASE_URL, FAMILY_STORAGE_KEY } from "@/lib/api";
import { authHeaders, finishLogin, forgetIdToken, isNativeApp, isNativeAuthCallback, logout, openLoginUrl, prepareLoginUrl, restoreLogin } from "@/lib/auth";
import { CONNECTION_ERROR_MESSAGE, fetchWithTimeout } from "@/lib/fetch-timeout";
import { clearCachedWorkspace, discardPreloadedWorkspace, preloadWorkspace, readCachedWorkspace, savedFamilyId } from "@/lib/workspace-cache";

// Matches the API client limit: long enough for a Lambda cold start, short enough to offer a retry.
const SESSION_TIMEOUT_MS = 15_000;
const CONFIG_TIMEOUT_MS = 8_000;

type GateScreen = "checking" | "login" | "error" | "withdrawn";

export function AuthGate({ children }: { children: ReactNode }) {
  const [receipt,setReceipt] = useState("");
  useEffect(() => {
    const received = (event: Event) => {
      clearCachedWorkspace();
      setReceipt((event as CustomEvent<string>).detail);
    };
    window.addEventListener("babylog-withdrawn", received);
    return () => window.removeEventListener("babylog-withdrawn", received);
  }, []);
  const [ready, setReady] = useState(false);
  const [screen, setScreen] = useState<GateScreen>("checking");
  const [message, setMessage] = useState("");
  const [loginUrl, setLoginUrl] = useState("");
  const [nativeApp, setNativeApp] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Remounts the signed-in screens when the server reports a different family than the one shown early.
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    let active = true;
    let removeNativeListener: (() => Promise<void>) | undefined;
    const handledCallbacks = new Set<string>();

    function dropEarlyWorkspace() {
      discardPreloadedWorkspace();
      clearCachedWorkspace();
    }

    async function loadAuthenticatedSession(canRenew = true): Promise<void> {
      const familyId = savedFamilyId();
      // A dashboard saved earlier today is shown at once; the session is then confirmed behind it.
      const showingSaved = Boolean(familyId && readCachedWorkspace(familyId));
      if (familyId) preloadWorkspace(familyId);
      if (showingSaved && active) setReady(true);

      let response: Response;
      try {
        response = await fetchWithTimeout(`${API_BASE_URL}/api/v1/session`, { method: "POST", headers: authHeaders() }, SESSION_TIMEOUT_MS);
      } catch {
        // The saved screen stays usable and reports the failed refresh itself.
        if (showingSaved) return;
        discardPreloadedWorkspace();
        throw new Error(CONNECTION_ERROR_MESSAGE);
      }
      if (!active) return;
      if (response.status === 423) {
        dropEarlyWorkspace();
        setReady(false);
        setLoginUrl("");
        setMessage("탈퇴 및 삭제 요청이 접수되어 계정 이용이 중지됐어요. 다른 아이디로 로그인해 주세요.");
        setScreen("withdrawn");
        return;
      }
      if (response.status === 401 && canRenew) {
        // The server no longer accepts a token this device still considered valid.
        discardPreloadedWorkspace();
        forgetIdToken();
        const renewed = await restoreLogin().catch(error => {
          // Without a token the screens shown early cannot work; offer the retry screen instead.
          if (active) setReady(false);
          throw error;
        });
        if (renewed) {
          await loadAuthenticatedSession(false);
          // The screens shown early loaded with the rejected token; start them again with the renewed one.
          if (showingSaved && active) setGeneration(value => value + 1);
          return;
        }
      }
      if (response.status === 401 || response.status === 403) {
        dropEarlyWorkspace();
        setReady(false);
        throw new Error("로그인 세션이 만료됐어요. 다시 로그인해 주세요.");
      }
      if (!response.ok) {
        if (showingSaved) return;
        discardPreloadedWorkspace();
        throw new Error(CONNECTION_ERROR_MESSAGE);
      }
      const session = await response.json();
      if (session.familyId) localStorage.setItem(FAMILY_STORAGE_KEY, session.familyId);
      else localStorage.removeItem(FAMILY_STORAGE_KEY);
      if ((session.familyId ?? null) !== familyId) {
        dropEarlyWorkspace();
        if (showingSaved && active) setGeneration(value => value + 1);
      }
      if (active) setReady(true);
    }

    let logoutWarning = "";
    async function showLogin(prompt = "로그인하고 가족의 기록을 이어서 확인하세요.") {
      // Whoever signs in next may be a different guardian, so nothing saved may be shown early for them.
      dropEarlyWorkspace();
      const url = await prepareLoginUrl();
      if (!active) return;
      setLoginUrl(url);
      setMessage(logoutWarning || prompt);
      setScreen("login");
    }

    function onLogout() {
      logoutWarning = "";
      window.scrollTo(0, 0);
      setReady(false);
      setReceipt("");
      setScreen("checking");
      setLoginUrl("");
      dropEarlyWorkspace();
      try { localStorage.removeItem(FAMILY_STORAGE_KEY); } catch { /* Storage may be unavailable. */ }
      void showLogin().catch(() => {
        if (!active) return;
        setMessage("로그인 화면을 준비하지 못했어요. 다시 시도해 주세요.");
        setScreen("error");
      });
    }

    function onLogoutError() {
      logoutWarning = "앱에서 로그아웃했지만 브라우저에는 로그인 정보가 남아 있을 수 있어요.";
      setMessage(logoutWarning);
    }

    async function handleNativeCallback(url: string) {
      if (handledCallbacks.has(url) || !(await isNativeAuthCallback(url))) return;
      const params = new URL(url).searchParams;
      // Cognito returns the same bare callback URL on every logout.
      if (params.has("code") || params.has("error")) handledCallbacks.add(url);
      const { Browser } = await import("@capacitor/browser");
      await Browser.close().catch(() => undefined);
      if (!params.has("code") && !params.has("error")) return;
      if (!params.has("code")) {
        await finishLogin(url);
        await showLogin("로그인이 완료되지 않았어요. 다시 시도해 주세요.");
        return;
      }
      logoutWarning = "";
      await finishLogin(url);
      if (!await restoreLogin()) {
        await showLogin("로그인 정보를 확인하지 못했어요. 다시 로그인해 주세요.");
        return;
      }
      await loadAuthenticatedSession();
    }

    async function check() {
      setScreen("checking");
      setMessage("");
      setLoginUrl("");
      try {
        if (await isNativeApp()) {
          if (active) setNativeApp(true);
          const { App } = await import("@capacitor/app");
          const listener = await App.addListener("appUrlOpen", ({ url }) => {
            void handleNativeCallback(url).catch(error => {
              if (active) {
                setMessage(error instanceof Error ? error.message : "로그인을 완료하지 못했어요.");
                setScreen("error");
              }
            });
          });
          removeNativeListener = () => listener.remove();
          if (attempt === 0) {
            const launch = await App.getLaunchUrl();
            if (launch?.url) await handleNativeCallback(launch.url);
          }
        }

        await finishLogin();
        // A saved login goes straight to the session; the sign-in settings are only needed to offer a login.
        if (await restoreLogin()) {
          await loadAuthenticatedSession();
          return;
        }

        const config = await fetchWithTimeout(`${API_BASE_URL}/api/v1/session/config`, { cache: "no-store" }, CONFIG_TIMEOUT_MS)
          .catch(() => { throw new Error("서비스에 연결하지 못했어요. 인터넷 연결을 확인해 주세요."); });
        if (!config.ok) throw new Error("서비스에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.");
        const settings = await config.json();
        if (settings.authenticationRequired === false) {
          if (active) setReady(true);
          return;
        }
        if (settings.authenticationRequired !== true) throw new Error("로그인 설정을 확인하지 못했어요. 다시 시도해 주세요.");
        await showLogin();
      } catch (error) {
        if (!active) return;
        const detail = error instanceof Error ? error.message : "로그인 상태를 확인하지 못했어요.";
        if (detail.includes("다시 로그인") || detail.includes("로그인이 취소")) {
          try { await showLogin(detail); return; } catch { /* Show the retry screen below. */ }
        }
        setMessage(detail === "Failed to fetch" || detail === "Load failed"
          ? "인터넷 연결이 불안정해요. 연결을 확인한 뒤 다시 시도해 주세요."
          : detail);
        setScreen("error");
      }
    }

    window.addEventListener("babylog-logout", onLogout);
    window.addEventListener("babylog-logout-error", onLogoutError);
    void check();
    return () => {
      active = false;
      window.removeEventListener("babylog-logout", onLogout);
      window.removeEventListener("babylog-logout-error", onLogoutError);
      void removeNativeListener?.();
    };
  }, [attempt]);

  if (receipt) return <WithdrawalReceipt receipt={receipt} />;
  if (ready) return <Fragment key={generation}>{children}</Fragment>;
  const isToyGame = process.env.NEXT_PUBLIC_PRODUCT === "toygame";
  const title = isToyGame ? "TOYGAME" : "BabyLog";
  const tagline = isToyGame ? "잠깐의 여유, 가볍게 한 판" : "기록하는 시간은 줄이고\n아이를 기억하는 시간은 늘리고";

  async function beginLogin() {
    if (!loginUrl) return;
    try {
      await openLoginUrl(loginUrl);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "로그인을 시작하지 못했어요.");
      setScreen("error");
    }
  }

  return (
    <main className="flex min-h-[100dvh] flex-col bg-canvas text-ink">
      <header className="relative overflow-hidden rounded-b-[2rem] bg-ink px-6 pb-10 pt-[max(3.5rem,env(safe-area-inset-top))] text-surface">
        <div className="pointer-events-none absolute -right-12 -top-16 size-56 rounded-full bg-sage/30 blur-3xl" aria-hidden="true" />
        <div className="relative mx-auto w-full max-w-md">
          <div className="mb-8 inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3 py-1.5 text-sm font-bold tracking-wide">
            <span className="grid size-6 place-items-center rounded-full bg-accent text-xs text-white" aria-hidden="true">B</span>
            {title}
          </div>
          <h1 className="whitespace-pre-line text-[1.8rem] font-bold leading-tight tracking-tight">{tagline}</h1>
          {!isToyGame && <p className="mt-3 text-sm leading-6 text-white/75">오늘의 기록을 가족과 함께 이어가세요.</p>}
        </div>
      </header>

      <section className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-5 py-8" aria-live="polite">
        {screen === "checking" && (
          <div className="rounded-3xl border border-line bg-surface p-6 text-center shadow-sm">
            <span className="mx-auto mb-5 block size-10 animate-spin rounded-full border-4 border-line border-t-sage" aria-hidden="true" />
            <h2 className="text-lg font-bold">가족 기록을 준비하고 있어요</h2>
            <p className="mt-2 text-sm leading-6 text-ink-muted">잠시만 기다려 주세요.</p>
          </div>
        )}

        {screen === "login" && (
          <div className="rounded-3xl border border-line bg-surface p-6 shadow-sm">
            <p className="text-sm font-bold text-sage-deep">다시 오셨군요</p>
            <h2 className="mt-2 text-xl font-bold">가족 기록을 계속해 볼까요?</h2>
            <p className="mt-2 text-sm leading-6 text-ink-muted">{message}</p>
            {nativeApp
              ? <button className="action primary mt-6 min-h-14 w-full rounded-2xl text-base" onClick={() => void beginLogin()}>로그인하고 시작하기</button>
              : <a className="action primary mt-6 min-h-14 w-full rounded-2xl text-base" href={loginUrl}>로그인하고 시작하기</a>}
            <p className="mt-3 text-center text-xs leading-5 text-ink-muted">안전한 이메일 로그인으로 가족 기록을 보호해요.</p>
          </div>
        )}

        {(screen === "error" || screen === "withdrawn") && (
          <div className="rounded-3xl border border-line bg-surface p-6 shadow-sm">
            <h2 className="text-xl font-bold">{screen === "withdrawn" ? "이 계정은 이용이 중지됐어요" : "연결을 확인해 주세요"}</h2>
            <p className="mt-2 text-sm leading-6 text-ink-muted">{message}</p>
            <button className="action primary mt-6 min-h-14 w-full rounded-2xl text-base" onClick={() => setAttempt(value => value + 1)}>다시 시도</button>
            {screen === "withdrawn" && (
              <button className="action mt-3 min-h-14 w-full rounded-2xl text-base" onClick={logout}>
                다른 아이디로 로그인
              </button>
            )}
            {loginUrl && nativeApp && <button className="action mt-3 min-h-14 w-full rounded-2xl text-base" onClick={() => void beginLogin()}>로그인 화면 열기</button>}
            {loginUrl && !nativeApp && <a className="action mt-3 min-h-14 w-full rounded-2xl text-base" href={loginUrl}>로그인 화면 열기</a>}
          </div>
        )}

        {!isToyGame && <div className="mt-6 text-center"><PolicyLink />{screen !== "checking" && <WithdrawalStatus />}</div>}
      </section>
    </main>
  );
}
