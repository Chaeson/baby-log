import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AiPage } from "./ai-page";
import { askArchivedAi } from "@/lib/api";

vi.mock("@/components/workspace", () => ({
  useWorkspace: () => ({ family: { id: "family" }, dashboard: { children: [{ childId: "first", name: "첫째" }, { childId: "second", name: "둘째" }] } }),
}));
vi.mock("@/lib/api", () => ({ askArchivedAi: vi.fn() }));

describe("AiPage", () => {
  it("submits a child-scoped archive question and shows its answer with source dates", async () => {
    vi.mocked(askArchivedAi).mockResolvedValue({ answer: "첫째는 340ml를 기록했어요.", sources: ["2026-11-30"] });
    render(<AiPage />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "첫째 AI" }));
    await user.type(screen.getByRole("textbox", { name: "AI 질문" }), "첫째가 얼마나 먹었어?");
    await user.click(screen.getByRole("button", { name: "질문하기" }));
    await waitFor(() => expect(askArchivedAi).toHaveBeenCalledWith("family", { scope: "CHILD", childId: "first", question: "첫째가 얼마나 먹었어?" }));
    expect(await screen.findByRole("status")).toHaveTextContent("첫째는 340ml를 기록했어요.");
    expect(screen.getByText("참고 기록: 2026-11-30")).toBeInTheDocument();
  });
});
