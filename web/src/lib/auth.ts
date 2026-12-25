import { CONNECTION_ERROR_MESSAGE, fetchWithTimeout } from "./fetch-timeout";
import { WORKSPACE_CACHE_KEY } from "./storage-keys";

// The Cognito ID token is kept next to the refresh token so that reopening the
// app within its lifetime does not need a renewal round trip before the first screen.
let idToken: string | null = null;
let expiresAt = 0;
const sessionKey = "twinlog:auth:session:v1";
const refreshKey = "twinlog:auth:refresh:v1";
// Treat a token as expired slightly early so it cannot lapse while a request is in flight.
const EXPIRY_MARGIN_MS = 30_000;
const isFresh = (expiry: number) => Date.now() < expiry - EXPIRY_MARGIN_MS;

/** Drops only the ID token; the refresh token can still renew the login. */
export function forgetIdToken() {
  idToken = null;
  expiresAt = 0;
  try { localStorage.removeItem(sessionKey); } catch { /* Storage may be unavailable. */ }
  // Earlier versions kept the token in the browser session only.
  try { sessionStorage.removeItem(sessionKey); } catch { /* Storage may be unavailable. */ }
}

export function clearSavedLogin() {
  forgetIdToken();
  try { localStorage.removeItem(refreshKey); } catch { /* Storage may be unavailable. */ }
  // Records saved for this login must never greet whoever signs in next on the device.
  try { localStorage.removeItem(WORKSPACE_CACHE_KEY); } catch { /* Storage may be unavailable. */ }
}

function restoreSavedLogin() {
  if (idToken && isFresh(expiresAt)) return true;
  try {
    const raw = localStorage.getItem(sessionKey);
    if (!raw) return false;
    const saved: unknown = JSON.parse(raw);
    if (typeof saved !== "object" || saved === null ||
      typeof (saved as { idToken?: unknown }).idToken !== "string" ||
      typeof (saved as { expiresAt?: unknown }).expiresAt !== "number" ||
      !isFresh((saved as { expiresAt: number }).expiresAt)) {
      forgetIdToken();
      return false;
    }
    idToken = (saved as { idToken: string }).idToken;
    expiresAt = (saved as { expiresAt: number }).expiresAt;
    return true;
  } catch {
    forgetIdToken();
    return false;
  }
}

function saveLogin(token: string, expiresIn: number, refreshToken?: string) {
  idToken = token;
  expiresAt = Date.now() + expiresIn * 1000;
  try { localStorage.setItem(sessionKey, JSON.stringify({ idToken, expiresAt })); } catch { /* In-memory auth still works. */ }
  if (refreshToken) try { localStorage.setItem(refreshKey, refreshToken); } catch { /* The current tab can still stay signed in. */ }
}

export function authHeaders(): Record<string, string> {
  return restoreSavedLogin() && idToken ? { Authorization: `Bearer ${idToken}` } : {};
}
const domain = process.env.NEXT_PUBLIC_AUTH_DOMAIN ?? "";
const clientId = process.env.NEXT_PUBLIC_AUTH_CLIENT_ID ?? "";
const webRedirectUri = process.env.NEXT_PUBLIC_AUTH_REDIRECT_URI ?? "";
const nativeRedirectUri = process.env.NEXT_PUBLIC_NATIVE_AUTH_REDIRECT_URI ?? "";
const apiBaseUrl = (process.env.NEXT_PUBLIC_API_BASE_URL || "/backend").replace(/\/$/, "");
const key = "twinlog:oauth:pending";
const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function isNativeApp() {
  if (!nativeRedirectUri) return false;
  try {
    const { Capacitor } = await import("@capacitor/core");
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

async function redirectUriForRuntime() {
  if (await isNativeApp()) return nativeRedirectUri || webRedirectUri;
  return webRedirectUri;
}

export async function isNativeAuthCallback(url: string) {
  if (!nativeRedirectUri) return false;
  try {
    const received = new URL(url);
    const expected = new URL(nativeRedirectUri);
    return received.protocol === expected.protocol && received.host === expected.host && received.pathname === expected.pathname;
  } catch {
    return false;
  }
}

// Only an answer that rejects the refresh token itself ends the saved login.
const REJECTED_LOGIN_STATUSES = [400, 401, 403];

/**
 * Returns false when there is no usable saved login. A slow or unreachable
 * server throws instead, so a brief outage never signs the family out.
 */
export async function restoreLogin() {
  if (authHeaders().Authorization) return true;
  let refreshToken: string | null;
  try { refreshToken = localStorage.getItem(refreshKey); } catch { return false; }
  if (!refreshToken) return false;
  let response: Response;
  try { response = await fetchWithTimeout(`${apiBaseUrl}/api/v1/auth/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refreshToken }),
  }); } catch {
    throw new Error(CONNECTION_ERROR_MESSAGE);
  }
  if (REJECTED_LOGIN_STATUSES.includes(response.status)) {
    clearSavedLogin();
    return false;
  }
  if (!response.ok) throw new Error(CONNECTION_ERROR_MESSAGE);
  const result = await response.json().catch(() => null) as { idToken?: unknown; expiresIn?: unknown } | null;
  if (typeof result?.idToken !== "string" || typeof result.expiresIn !== "number") throw new Error(CONNECTION_ERROR_MESSAGE);
  saveLogin(result.idToken, result.expiresIn);
  return true;
}

export async function prepareLoginUrl() {
  const redirectUri = await redirectUriForRuntime();
  if (!domain.startsWith("https://") || !clientId || !redirectUri) throw new Error("로그인 연결 설정이 필요합니다.");
  const verifier = encode(crypto.getRandomValues(new Uint8Array(32)));
  const state = encode(crypto.getRandomValues(new Uint8Array(32)));
  sessionStorage.setItem(key, JSON.stringify({ verifier, state, createdAt: Date.now() }));
  const challenge = encode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  return `${domain}/oauth2/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: "code", scope: "openid email", state, code_challenge: challenge, code_challenge_method: "S256" })}`;
}

export async function openLoginUrl(url: string) {
  if (await isNativeApp()) {
    const { Browser } = await import("@capacitor/browser");
    await Browser.open({ url });
    return;
  }
  location.assign(url);
}

let callbackPromise: Promise<void> | null = null;
export function finishLogin(callbackUrl?: string): Promise<void> {
  if (callbackUrl) return finish(callbackUrl);
  if (callbackPromise) return callbackPromise;
  callbackPromise = finish().finally(() => { callbackPromise = null; });
  return callbackPromise;
}
async function finish(callbackUrl?: string) {
  const params = new URLSearchParams(callbackUrl ? new URL(callbackUrl).search : location.search);
  if (!params.has("code") && !params.has("error")) return;
  const nativeApp = await isNativeApp();
  const redirectUri = nativeApp ? nativeRedirectUri || webRedirectUri : webRedirectUri;
  if (callbackUrl && !(await isNativeAuthCallback(callbackUrl))) throw new Error("로그인 주소를 확인할 수 없어요.");
  const raw = sessionStorage.getItem(key);
  sessionStorage.removeItem(key);
  if (!callbackUrl) history.replaceState(null, "", location.pathname);
  if (!raw || params.has("error")) throw new Error("로그인이 취소되었거나 만료됐어요.");
  const pending = JSON.parse(raw);
  if (pending.state !== params.get("state") || Date.now() - pending.createdAt > 600_000) throw new Error("로그인을 다시 시작해 주세요.");
  const response = await fetchWithTimeout(`${apiBaseUrl}/api/v1/auth/token`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(nativeApp
      ? { code: params.get("code")!, codeVerifier: pending.verifier, redirectUri }
      : { code: params.get("code")!, codeVerifier: pending.verifier }),
  });
  if (!response.ok) throw new Error("로그인을 완료하지 못했어요.");
  const result = await response.json();
  if (typeof result.idToken !== "string" || typeof result.expiresIn !== "number") throw new Error("로그인 응답을 확인할 수 없어요.");
  saveLogin(result.idToken, result.expiresIn, typeof result.refreshToken === "string" ? result.refreshToken : undefined);
}
export async function logout() {
  clearSavedLogin();
  try { sessionStorage.removeItem(key); } catch { /* Storage may be unavailable. */ }
  window.dispatchEvent(new Event("babylog-logout"));
  const native = await isNativeApp();
  const url = `${domain}/logout?${new URLSearchParams({
    client_id: clientId, logout_uri: native ? nativeRedirectUri : webRedirectUri,
  })}`;
  if (!native) {
    location.replace(url);
    return;
  }
  try {
    const { Browser } = await import("@capacitor/browser");
    await Browser.open({ url });
  } catch {
    window.dispatchEvent(new Event("babylog-logout-error"));
  }
}
