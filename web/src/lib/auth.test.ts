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

it("restores a still-valid login after a page refresh", async () => {
  sessionStorage.setItem("twinlog:auth:session:v1", JSON.stringify({
    idToken: "restored-id-token",
    expiresAt: Date.now() + 60_000,
  }));

  const { authHeaders } = await import("./auth");

  expect(authHeaders()).toEqual({ Authorization: "Bearer restored-id-token" });
});

it("does not restore an expired saved login", async () => {
  sessionStorage.setItem("twinlog:auth:session:v1", JSON.stringify({
    idToken: "expired-id-token",
    expiresAt: Date.now() - 1,
  }));

  const { authHeaders } = await import("./auth");

  expect(authHeaders()).toEqual({});
  expect(sessionStorage.getItem("twinlog:auth:session:v1")).toBeNull();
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
