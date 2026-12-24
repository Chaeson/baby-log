import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { AuthGate } from "./auth-gate";

const { prepareLoginUrl, restoreLogin, isNativeApp } = vi.hoisted(() => ({
  prepareLoginUrl: vi.fn(),
  restoreLogin: vi.fn(),
  isNativeApp: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  API_BASE_URL: "https://api.example.com",
  FAMILY_STORAGE_KEY: "twinlog:family:v1",
}));

vi.mock("@/lib/auth", () => ({
  authHeaders: () => ({}),
  finishLogin: vi.fn().mockResolvedValue(undefined),
  isNativeApp,
  isNativeAuthCallback: vi.fn().mockResolvedValue(false),
  openLoginUrl: vi.fn(),
  login: vi.fn(),
  prepareLoginUrl,
  restoreLogin,
}));

beforeEach(() => {
  prepareLoginUrl.mockReset().mockResolvedValue("https://auth.example.com/oauth2/authorize?client_id=client-id");
  restoreLogin.mockReset().mockResolvedValue(false);
  isNativeApp.mockReset().mockResolvedValue(false);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ authenticationRequired: true }),
  }));
});

it("renders Cognito login as a normal external link", async () => {
  render(<AuthGate><p>보호된 화면</p></AuthGate>);

  const link = await screen.findByRole("link", { name: "로그인하고 시작하기" });

  expect(link).toHaveAttribute("href", "https://auth.example.com/oauth2/authorize?client_id=client-id");
  expect(prepareLoginUrl).toHaveBeenCalledOnce();
});
