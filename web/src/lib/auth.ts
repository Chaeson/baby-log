// Keep the short-lived Cognito ID token in the current browser session only.
// This survives a refresh but is cleared when the browser session ends.
let idToken: string | null = null;
let expiresAt = 0;
const sessionKey = "twinlog:auth:session:v1";
const refreshKey = "twinlog:auth:refresh:v1";

function clearSessionLogin() {
  idToken = null;
  expiresAt = 0;
  try { sessionStorage.removeItem(sessionKey); } catch { /* Storage may be unavailable. */ }
}

function clearSavedLogin() {
  clearSessionLogin();
  try { localStorage.removeItem(refreshKey); } catch { /* Storage may be unavailable. */ }
}

function restoreSavedLogin() {
  if (idToken && Date.now() < expiresAt) return true;
  try {
    const raw = sessionStorage.getItem(sessionKey);
    if (!raw) return false;
    const saved: unknown = JSON.parse(raw);
    if (typeof saved !== "object" || saved === null ||
      typeof (saved as { idToken?: unknown }).idToken !== "string" ||
      typeof (saved as { expiresAt?: unknown }).expiresAt !== "number" ||
      Date.now() >= (saved as { expiresAt: number }).expiresAt) {
      clearSessionLogin();
      return false;
    }
    idToken = (saved as { idToken: string }).idToken;
    expiresAt = (saved as { expiresAt: number }).expiresAt;
    return true;
  } catch {
    clearSessionLogin();
    return false;
  }
}

function saveLogin(token: string, expiresIn: number, refreshToken?: string) {
  idToken = token;
  expiresAt = Date.now() + expiresIn * 1000;
  try { sessionStorage.setItem(sessionKey, JSON.stringify({ idToken, expiresAt })); } catch { /* In-memory auth still works. */ }
  if (refreshToken) try { localStorage.setItem(refreshKey, refreshToken); } catch { /* The current tab can still stay signed in. */ }
}

export function authHeaders(): Record<string, string> {
  return restoreSavedLogin() && idToken ? { Authorization: `Bearer ${idToken}` } : {};
}
const domain = process.env.NEXT_PUBLIC_AUTH_DOMAIN ?? "";
const clientId = process.env.NEXT_PUBLIC_AUTH_CLIENT_ID ?? "";
const redirectUri = process.env.NEXT_PUBLIC_AUTH_REDIRECT_URI ?? "";
const apiBaseUrl = (process.env.NEXT_PUBLIC_API_BASE_URL || "/backend").replace(/\/$/, "");
const key = "twinlog:oauth:pending";
const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function restoreLogin() {
  if (authHeaders().Authorization) return true;
  let refreshToken: string | null;
  try { refreshToken = localStorage.getItem(refreshKey); } catch { return false; }
  if (!refreshToken) return false;
  const response = await fetch(`${apiBaseUrl}/api/v1/auth/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refreshToken }),
  });
  if (!response.ok) {
    clearSavedLogin();
    return false;
  }
  const result = await response.json();
  if (typeof result.idToken !== "string" || typeof result.expiresIn !== "number") {
    clearSavedLogin();
    return false;
  }
  saveLogin(result.idToken, result.expiresIn);
  return true;
}

export async function prepareLoginUrl() {
  if (!domain.startsWith("https://") || !clientId || !redirectUri) throw new Error("로그인 연결 설정이 필요합니다.");
  const verifier = encode(crypto.getRandomValues(new Uint8Array(32)));
  const state = encode(crypto.getRandomValues(new Uint8Array(32)));
  sessionStorage.setItem(key, JSON.stringify({ verifier, state, createdAt: Date.now() }));
  const challenge = encode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  return `${domain}/oauth2/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: "code", scope: "openid email", state, code_challenge: challenge, code_challenge_method: "S256" })}`;
}

let callbackPromise: Promise<void> | null = null;
export function finishLogin(): Promise<void> {
  if (callbackPromise) return callbackPromise;
  callbackPromise = finish().finally(() => { callbackPromise = null; });
  return callbackPromise;
}
async function finish() {
  const params = new URLSearchParams(location.search);
  if (!params.has("code") && !params.has("error")) return;
  const raw = sessionStorage.getItem(key);
  sessionStorage.removeItem(key);
  history.replaceState(null, "", location.pathname);
  if (!raw || params.has("error")) throw new Error("로그인이 취소되었거나 만료됐어요.");
  const pending = JSON.parse(raw);
  if (pending.state !== params.get("state") || Date.now() - pending.createdAt > 600_000) throw new Error("로그인을 다시 시작해 주세요.");
  const response = await fetch(`${apiBaseUrl}/api/v1/auth/token`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: params.get("code")!, codeVerifier: pending.verifier }),
  });
  if (!response.ok) throw new Error("로그인을 완료하지 못했어요.");
  const result = await response.json();
  if (typeof result.idToken !== "string" || typeof result.expiresIn !== "number") throw new Error("로그인 응답을 확인할 수 없어요.");
  saveLogin(result.idToken, result.expiresIn, typeof result.refreshToken === "string" ? result.refreshToken : undefined);
}
export function logout() {
  clearSavedLogin();
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  location.assign(`${domain}/logout?${new URLSearchParams({ client_id: clientId, logout_uri: redirectUri })}`);
}
