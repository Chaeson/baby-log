import { beforeEach, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_AUTH_DOMAIN", "https://auth.example.com");
  vi.stubEnv("NEXT_PUBLIC_AUTH_CLIENT_ID", "client-id");
  vi.stubEnv("NEXT_PUBLIC_AUTH_REDIRECT_URI", "https://app.example.com/dashboard");
  vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "https://api.example.com");
  sessionStorage.clear();
  localStorage.clear();
  history.replaceState(null, "", "/dashboard");
});

it("prepares a normal HTTPS login link without navigating", async () => {
  const { prepareLoginUrl } = await import("./auth");

  const url = new URL(await prepareLoginUrl());

  expect(url.origin).toBe("https://auth.example.com");
  expect(url.pathname).toBe("/oauth2/authorize");
  expect(url.searchParams.get("client_id")).toBe("client-id");
  expect(url.searchParams.get("redirect_uri")).toBe("https://app.example.com/dashboard");
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(JSON.parse(sessionStorage.getItem("twinlog:oauth:pending")!)).toMatchObject({
    verifier: expect.any(String),
    state: url.searchParams.get("state"),
    createdAt: expect.any(Number),
  });
  expect(location.href).toBe("http://localhost:3000/dashboard");
});

it("restores a still-valid login after the app is reopened", async () => {
  localStorage.setItem("twinlog:auth:session:v1", JSON.stringify({
    idToken: "restored-id-token",
    expiresAt: Date.now() + 600_000,
  }));
  const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);

  const { authHeaders, restoreLogin } = await import("./auth");

  expect(authHeaders()).toEqual({ Authorization: "Bearer restored-id-token" });
  await expect(restoreLogin()).resolves.toBe(true);
  expect(fetcher).not.toHaveBeenCalled();
});

it("does not restore an expired saved login", async () => {
  localStorage.setItem("twinlog:auth:session:v1", JSON.stringify({
    idToken: "expired-id-token",
    expiresAt: Date.now() - 1,
  }));

  const { authHeaders } = await import("./auth");

  expect(authHeaders()).toEqual({});
  expect(localStorage.getItem("twinlog:auth:session:v1")).toBeNull();
});

it("does not use a token that is about to expire", async () => {
  localStorage.setItem("twinlog:auth:session:v1", JSON.stringify({
    idToken: "almost-expired-id-token",
    expiresAt: Date.now() + 5_000,
  }));

  const { authHeaders } = await import("./auth");

  expect(authHeaders()).toEqual({});
});

it("ignores a corrupted saved login", async () => {
  localStorage.setItem("twinlog:auth:session:v1", "{not json");

  const { authHeaders } = await import("./auth");

  expect(authHeaders()).toEqual({});
  expect(localStorage.getItem("twinlog:auth:session:v1")).toBeNull();
});

it("keeps the refresh token when the renewal cannot reach the server", async () => {
  localStorage.setItem("twinlog:auth:refresh:v1", "long-lived-refresh-token");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
  const { restoreLogin } = await import("./auth");

  await expect(restoreLogin()).rejects.toThrow("서버에 연결하지 못했어요");

  expect(localStorage.getItem("twinlog:auth:refresh:v1")).toBe("long-lived-refresh-token");
});

it("keeps the refresh token when the login service is temporarily failing", async () => {
  localStorage.setItem("twinlog:auth:refresh:v1", "long-lived-refresh-token");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 502 })));
  const { restoreLogin } = await import("./auth");

  await expect(restoreLogin()).rejects.toThrow("서버에 연결하지 못했어요");

  expect(localStorage.getItem("twinlog:auth:refresh:v1")).toBe("long-lived-refresh-token");
});

it("signs out only when the refresh token itself is rejected", async () => {
  localStorage.setItem("twinlog:auth:refresh:v1", "revoked-refresh-token");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
  const { restoreLogin } = await import("./auth");

  await expect(restoreLogin()).resolves.toBe(false);

  expect(localStorage.getItem("twinlog:auth:refresh:v1")).toBeNull();
});

it("removes the saved dashboard together with a rejected login", async () => {
  localStorage.setItem("twinlog:auth:refresh:v1", "revoked-refresh-token");
  localStorage.setItem("twinlog:workspace:v1", JSON.stringify({ family: { id: "family", name: "이전 가족" } }));
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
  const { restoreLogin } = await import("./auth");

  await expect(restoreLogin()).resolves.toBe(false);

  expect(localStorage.getItem("twinlog:workspace:v1")).toBeNull();
});

it("forgets only the ID token so the refresh token can renew it", async () => {
  localStorage.setItem("twinlog:auth:refresh:v1", "long-lived-refresh-token");
  localStorage.setItem("twinlog:auth:session:v1", JSON.stringify({ idToken: "id-token", expiresAt: Date.now() + 600_000 }));
  const { authHeaders, forgetIdToken } = await import("./auth");

  forgetIdToken();

  expect(authHeaders()).toEqual({});
  expect(localStorage.getItem("twinlog:auth:refresh:v1")).toBe("long-lived-refresh-token");
});

it("refreshes an expired browser session with the saved Cognito refresh token", async () => {
  localStorage.setItem("twinlog:auth:refresh:v1", "long-lived-refresh-token");
  const fetcher = vi.fn().mockResolvedValue(Response.json({ idToken: "renewed-id-token", expiresIn: 86_400 }));
  vi.stubGlobal("fetch", fetcher);
  const { authHeaders, restoreLogin } = await import("./auth");

  await expect(restoreLogin()).resolves.toBe(true);

  expect(fetcher).toHaveBeenCalledWith("https://api.example.com/api/v1/auth/refresh", expect.objectContaining({
    method: "POST", body: JSON.stringify({ refreshToken: "long-lived-refresh-token" }),
  }));
  expect(authHeaders()).toEqual({ Authorization: "Bearer renewed-id-token" });
});

it("rejects a callback with the wrong state without sending its code", async () => {
  sessionStorage.setItem("twinlog:oauth:pending", JSON.stringify({ verifier: "secret", state: "expected", createdAt: Date.now() }));
  history.replaceState(null, "", "/dashboard?code=code&state=wrong");
  const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
  const { finishLogin, authHeaders } = await import("./auth");
  await expect(finishLogin()).rejects.toThrow("로그인을 다시 시작");
  expect(fetcher).not.toHaveBeenCalled();
  expect(authHeaders()).toEqual({});
  expect(location.search).toBe("");
});
it("rejects an expired pending login", async () => {
  sessionStorage.setItem("twinlog:oauth:pending", JSON.stringify({ verifier: "secret", state: "state", createdAt: Date.now() - 601_000 }));
  history.replaceState(null, "", "/dashboard?code=code&state=state");
  const { finishLogin } = await import("./auth");
  await expect(finishLogin()).rejects.toThrow("로그인을 다시 시작");
});

it("exchanges the callback through the TwinLog API instead of Cognito in the browser", async () => {
  sessionStorage.setItem("twinlog:oauth:pending", JSON.stringify({ verifier: "v".repeat(64), state: "expected", createdAt: Date.now() }));
  history.replaceState(null, "", "/dashboard?code=authorization-code&state=expected");
  const fetcher = vi.fn().mockResolvedValue(Response.json({ idToken: "id-token", expiresIn: 3600 }));
  vi.stubGlobal("fetch", fetcher);
  const { finishLogin, authHeaders } = await import("./auth");

  await finishLogin();

  expect(fetcher).toHaveBeenCalledWith("https://api.example.com/api/v1/auth/token", expect.objectContaining({
    method: "POST",
    body: JSON.stringify({ code: "authorization-code", codeVerifier: "v".repeat(64) }),
  }));
  expect(authHeaders()).toEqual({ Authorization: "Bearer id-token" });
});
