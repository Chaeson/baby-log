import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { VoiceRecordForm } from "../components/voice-record-form";
import { ApiError, request } from "@/lib/api";
import { mockDashboard } from "../mock-data";

vi.mock("@/lib/api", async original => ({ ...await original<typeof import("@/lib/api")>(), request: vi.fn() }));
beforeEach(() => { vi.mocked(request).mockReset(); });

it("requires confirmation and retains the same key when a save response is lost", async () => {
  const user = userEvent.setup(); const onSaved = vi.fn().mockResolvedValue(undefined);
  const event = { childId: mockDashboard.children[0].childId, type: "FEEDING", amountMl: 120 };
  vi.mocked(request).mockResolvedValueOnce({ events: [event] }).mockRejectedValueOnce(new ApiError("offline", 0)).mockResolvedValueOnce({ saved: true });
  render(<VoiceRecordForm transcript="첫째 분유 120" familyId="family" childSummaries={mockDashboard.children} onSaved={onSaved} />);
  expect(screen.queryByRole("button", { name: "기록 내용 확인" })).not.toBeInTheDocument();
  expect(onSaved).not.toHaveBeenCalled();
  await user.click(await screen.findByRole("button", { name: "기록하기" }));
  const first = JSON.parse(vi.mocked(request).mock.calls[1][1]!.body as string);
  expect(screen.getByRole("textbox")).toBeDisabled();
  await user.click(await screen.findByRole("button", { name: "같은 요청 다시 확인" }));
  const retry = JSON.parse(vi.mocked(request).mock.calls[2][1]!.body as string);
  expect(retry).toEqual(first);
  expect(onSaved).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "기록하기" })).not.toBeInTheDocument();
});

it("failed parsing never saves any event", async () => {
  vi.mocked(request).mockRejectedValue(new ApiError("ambiguous", 400));
  render(<VoiceRecordForm transcript="분유 안 먹었어" familyId="family" childSummaries={mockDashboard.children} onSaved={vi.fn()} />);
  expect(await screen.findByText(/ambiguous.*아직 저장되지 않았어요/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "기록하기" })).not.toBeInTheDocument();
});

it("rebuilds the record preview after the recognized text is edited", async () => {
  const childId = mockDashboard.children[0].childId;
  vi.mocked(request)
    .mockResolvedValueOnce({ events: [{ childId, type: "FEEDING", amountMl: 40 }] })
    .mockResolvedValueOnce({ events: [{ childId, type: "FEEDING", amountMl: 120 }] });
  render(<VoiceRecordForm transcript="첫째 분유 사십" familyId="family" childSummaries={mockDashboard.children} onSaved={vi.fn()} />);
  expect(await screen.findByRole("spinbutton", { name: "1번째 분유량" })).toHaveValue(40);
  await userEvent.setup().clear(screen.getByRole("textbox"));
  await userEvent.setup().type(screen.getByRole("textbox"), "첫째 분유 120");
  await waitFor(() => expect(screen.getByRole("spinbutton", { name: "1번째 분유량" })).toHaveValue(120));
  expect(vi.mocked(request).mock.calls.filter(([path]) => path.endsWith("/voice/parse"))).toHaveLength(2);
});
