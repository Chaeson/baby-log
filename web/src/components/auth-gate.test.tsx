import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { AuthGate } from "./auth-gate";

const { prepareLoginUrl, restoreLogin } = vi.hoisted(() => ({ prepareLoginUrl: vi.fn(), restoreLogin: vi.fn() }));

vi.mock("@/lib/api", () => ({
  API_BASE_URL: "https://api.example.com",
  FAMILY_STORAGE_KEY: "twinlog:family:v1",
}));

vi.mock("@/lib/auth", () => ({
  authHeaders: () => ({}),
  finishLogin: vi.fn().mockResolvedValue(undefined),
  login: vi.fn(),
  prepareLoginUrl,
  restoreLogin,
}));

beforeEach(() => {
  prepareLoginUrl.mockReset().mockResolvedValue("https://auth.example.com/oauth2/authorize?client_id=client-id");
  restoreLogin.mockReset().mockResolvedValue(false);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ authenticationRequired: true }),
  }));
});

it("renders Cognito login as a normal external link", async () => {
  render(<AuthGate><p>보호된 화면</p></AuthGate>);

  const link = await screen.findByRole("link", { name: "이메일로 로그인 / 가입" });

  expect(link).toHaveAttribute("href", "https://auth.example.com/oauth2/authorize?client_id=client-id");
  expect(prepareLoginUrl).toHaveBeenCalledOnce();
});
