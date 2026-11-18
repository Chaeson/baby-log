import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { FormulaSettings } from "./formula-settings";
import { request } from "@/lib/api";

vi.mock("@/lib/api", () => ({ request: vi.fn() }));

describe("FormulaSettings", () => {
  it("creates a formula product and opens its first can", async () => {
    vi.mocked(request)
      .mockResolvedValueOnce({ id: "product-1" })
      .mockResolvedValueOnce({ id: "can-1" });
    render(<FormulaSettings familyId="family" onChanged={vi.fn()} />);
    const user = userEvent.setup();
    await user.type(screen.getByRole("textbox", { name: "분유 제품명" }), "테스트 분유");
    await user.clear(screen.getByRole("spinbutton", { name: "한 캔 용량" }));
    await user.type(screen.getByRole("spinbutton", { name: "한 캔 용량" }), "800");
    await user.click(screen.getByRole("button", { name: "제품 저장하고 새 캔 열기" }));
    expect(request).toHaveBeenNthCalledWith(1, "/families/family/formula-products", expect.objectContaining({ method: "POST" }));
    expect(request).toHaveBeenNthCalledWith(2, "/families/family/formula-cans", expect.objectContaining({
      method: "POST", body: JSON.stringify({ productId: "product-1" }),
    }));
  });
});
