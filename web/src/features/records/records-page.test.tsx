import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RecordsPage, filterEvents, timelineAccentClass } from "./records-page";
import { deleteCareEvent, loadGrowthHistory, loadHealthRecords, loadTimeline, recordCare, request, updateCareEvent, type TimelineEvent } from "@/lib/api";
vi.mock("@/components/workspace", () => ({ useWorkspace: () => ({ family: { id: "family" }, dashboard: { children: [{ childId: "a", name: "첫째" }, { childId: "b", name: "둘째" }] }, refresh: vi.fn() }) }));
vi.mock("@/lib/api", () => ({ deleteCareEvent: vi.fn(), loadTimeline: vi.fn(), loadHealthRecords: vi.fn(), loadGrowthHistory: vi.fn(), recordCare: vi.fn(), request: vi.fn(), updateCareEvent: vi.fn() }));
const event = (id: string, childId: string, type: TimelineEvent["eventType"], diaperType: TimelineEvent["diaperType"] = null): TimelineEvent => ({ id, childId, childName: childId === "a" ? "첫째" : "둘째", eventType: type, diaperType, occurredAt: "2026-09-07T05:00:00Z", amountMl: type === "FEEDING" ? 120 : null, startedAt: null, endedAt: null, memo: null, burped: null });
describe("date timeline", () => {
  beforeEach(() => {
    vi.mocked(loadTimeline).mockReset();
    vi.mocked(loadHealthRecords).mockReset().mockResolvedValue({ familyId: "family", from: "", to: "", records: [] });
    vi.mocked(loadGrowthHistory).mockReset().mockResolvedValue({ familyId: "family", childId: "a", measurements: [] });
    vi.mocked(recordCare).mockReset().mockResolvedValue({ id: "saved", childId: "a" });
    vi.mocked(updateCareEvent).mockReset().mockResolvedValue(event("1", "a", "FEEDING"));
    vi.mocked(deleteCareEvent).mockReset().mockResolvedValue(undefined);
    vi.mocked(request).mockReset().mockResolvedValue({});
  });
  it("includes BOTH in both diaper filters and keeps child isolation", () => {
    const events = [event("1", "a", "DIAPER", "BOTH"), event("2", "b", "DIAPER", "PEE"), event("3", "a", "FEEDING")];
    expect(filterEvents(events, "a", "PEE").map((e) => e.id)).toEqual(["1"]);
    expect(filterEvents(events, "ALL", "POOP").map((e) => e.id)).toEqual(["1"]);
    expect(filterEvents(events, "ALL", "FEEDING").map((e) => e.id)).toEqual(["3"]);
  });

  it("filters vomit records separately", () => {
    const events = [event("1", "a", "VOMIT"), event("2", "b", "FEEDING")];
    expect(filterEvents(events, "ALL", "VOMIT").map((e) => e.id)).toEqual(["1"]);
  });

  it("uses a stable, distinct timeline accent for each child", () => {
    const children = [{ childId: "a", name: "첫째" }, { childId: "b", name: "둘째" }];

    expect(timelineAccentClass("a", children)).toBe("bg-sage");
    expect(timelineAccentClass("b", children)).toBe("bg-[#8d78a8]");
  });
  it("loads dates and filters server records on screen", async () => {
    vi.mocked(loadTimeline).mockResolvedValue({ familyId: "family", from: "2026-09-06T15:00:00Z", to: "2026-09-07T15:00:00Z", events: [event("1", "a", "FEEDING"), event("2", "b", "DIAPER", "POOP")] });
    render(<RecordsPage />);
    expect(await screen.findByText("첫째 · 분유 120ml")).toBeInTheDocument();
    await userEvent.setup().selectOptions(screen.getByRole("combobox", { name: "아이" }), "b");
    expect(screen.queryByText("첫째 · 분유 120ml")).not.toBeInTheDocument();
    expect(screen.getByText("둘째 · 대변")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "최근 7일" }));
    await waitFor(() => expect(loadTimeline).toHaveBeenCalledTimes(2));
  });

  it("records a temperature and refreshes health history", async () => {
    vi.mocked(loadTimeline).mockResolvedValue({ familyId: "family", from: "", to: "", events: [] });
    render(<RecordsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "건강 기록" }));
    await user.type(screen.getByRole("spinbutton", { name: "체온" }), "38.1");
    await user.type(screen.getByRole("textbox", { name: "건강 메모" }), "오른쪽 귀 측정");
    await user.click(screen.getByRole("button", { name: "체온 기록하기" }));
    expect(request).toHaveBeenCalledWith("/families/family/health/temperatures", expect.objectContaining({
      method: "POST",
      body: expect.stringContaining('"temperatureC":38.1'),
    }));
    await waitFor(() => expect(loadHealthRecords).toHaveBeenCalledTimes(2));
  });

  it("records raw growth measurements without inventing percentiles", async () => {
    vi.mocked(loadTimeline).mockResolvedValue({ familyId: "family", from: "", to: "", events: [] });
    render(<RecordsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "성장 기록" }));
    await user.type(screen.getByRole("spinbutton", { name: "몸무게" }), "7.25");
    await user.click(screen.getByRole("button", { name: "성장 기록하기" }));
    expect(request).toHaveBeenCalledWith("/families/family/growth-measurements", expect.objectContaining({ method: "POST" }));
  });

  it("manually records a past feeding for the selected child and refreshes the timeline", async () => {
    vi.mocked(loadTimeline).mockResolvedValue({ familyId: "family", from: "", to: "", events: [] });
    render(<RecordsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "수기 기록 추가" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "기록할 아이" }), "b");
    await user.type(screen.getByRole("spinbutton", { name: "분유량 (ml)" }), "90");
    fireEvent.change(screen.getByLabelText("기록 시각"), { target: { value: "2026-09-07T10:30" } });
    await user.click(screen.getByRole("radio", { name: "트림 했어요" }));
    await user.type(screen.getByRole("textbox", { name: "육아 기록 메모" }), "천천히 먹음");
    await user.click(screen.getByRole("button", { name: "분유 기록 저장" }));

    expect(recordCare).toHaveBeenCalledWith({
      type: "FEEDING", childId: "b", amountMl: 90,
      occurredAt: new Date("2026-09-07T10:30").toISOString(), burped: true, memo: "천천히 먹음",
    });
    await waitFor(() => expect(loadTimeline).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("status")).toHaveTextContent("분유 기록을 저장했어요");
  });

  it("manually records a completed sleep as one closed interval", async () => {
    vi.mocked(loadTimeline).mockResolvedValue({ familyId: "family", from: "", to: "", events: [] });
    render(<RecordsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "수기 기록 추가" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "기록 종류" }), "SLEEP");
    fireEvent.change(screen.getByLabelText("수면 시작 시각"), { target: { value: "2026-09-07T09:00" } });
    fireEvent.change(screen.getByLabelText("수면 종료 시각"), { target: { value: "2026-09-07T10:00" } });
    await user.click(screen.getByRole("button", { name: "수면 기록 저장" }));

    expect(recordCare).toHaveBeenCalledWith({
      type: "SLEEP_START", childId: "a",
      startedAt: new Date("2026-09-07T09:00").toISOString(),
      endedAt: new Date("2026-09-07T10:00").toISOString(),
    });
  });

  it("records a poop entry together with pee", async () => {
    vi.mocked(loadTimeline).mockResolvedValue({ familyId: "family", from: "", to: "", events: [] });
    render(<RecordsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "수기 기록 추가" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "기록 종류" }), "DIAPER");
    await user.selectOptions(screen.getByDisplayValue("소변"), "POOP");
    await user.click(screen.getByRole("button", { name: "대소변 기록 저장" }));

    expect(recordCare).toHaveBeenCalledWith(expect.objectContaining({ type: "DIAPER", diaperType: "BOTH" }));
  });

  it("manually records a vomit with its occurrence time", async () => {
    vi.mocked(loadTimeline).mockResolvedValue({ familyId: "family", from: "", to: "", events: [] });
    render(<RecordsPage />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "수기 기록 추가" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "기록 종류" }), "VOMIT");
    fireEvent.change(screen.getByLabelText("기록 시각"), { target: { value: "2026-09-07T10:30" } });
    await user.click(screen.getByRole("button", { name: "토함 기록 저장" }));
    expect(recordCare).toHaveBeenCalledWith({ type: "VOMIT", childId: "a", occurredAt: new Date("2026-09-07T10:30").toISOString() });
  });

  it("edits a feeding from the timeline and refreshes the records", async () => {
    vi.mocked(loadTimeline).mockResolvedValue({ familyId: "family", from: "", to: "", events: [{ ...event("1", "a", "FEEDING"), burped: true, memo: "기존 메모" }] });
    render(<RecordsPage />);
    expect(await screen.findByText("첫째 · 분유 120ml")).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "첫째 분유 수정" }));
    const amount = screen.getByRole("spinbutton", { name: "수정 분유량 (ml)" });
    await user.clear(amount);
    await user.type(amount, "130");
    const memo = screen.getByRole("textbox", { name: "수정 메모" });
    await user.clear(memo);
    await user.type(memo, "수정한 메모");
    await user.click(screen.getByRole("button", { name: "수정 저장" }));

    expect(updateCareEvent).toHaveBeenCalledWith("family", "1", expect.objectContaining({
      amountMl: 130, burped: true, memo: "수정한 메모",
    }));
    await waitFor(() => expect(loadTimeline).toHaveBeenCalledTimes(2));
  });

  it("reopens a completed sleep when its end time is cleared during editing", async () => {
    vi.mocked(loadTimeline).mockResolvedValue({ familyId: "family", from: "", to: "", events: [{
      ...event("sleep-1", "a", "SLEEP"),
      startedAt: "2026-09-07T05:00:00Z",
      endedAt: "2026-09-07T06:00:00Z",
    }] });
    render(<RecordsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "첫째 수면 수정" }));
    fireEvent.change(screen.getByLabelText("수정 수면 종료 시각"), { target: { value: "" } });
    await user.click(screen.getByRole("button", { name: "수정 저장" }));

    expect(updateCareEvent).toHaveBeenCalledWith("family", "sleep-1", expect.objectContaining({ endedAt: null }));
  });

  it("requires confirmation before deleting a timeline record", async () => {
    vi.mocked(loadTimeline).mockResolvedValue({ familyId: "family", from: "", to: "", events: [event("2", "b", "DIAPER", "POOP")] });
    render(<RecordsPage />);
    expect(await screen.findByText("둘째 · 대변")).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "둘째 대변 삭제" }));
    expect(screen.getByText("정말 삭제할까요? 이 작업은 되돌릴 수 없어요.")).toBeInTheDocument();
    expect(deleteCareEvent).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "삭제 확정" }));

    expect(deleteCareEvent).toHaveBeenCalledWith("family", "2");
    await waitFor(() => expect(loadTimeline).toHaveBeenCalledTimes(2));
  });

  it("keeps all date and time inputs shrinkable on narrow mobile screens", async () => {
    vi.mocked(loadTimeline).mockResolvedValue({ familyId: "family", from: "", to: "", events: [] });
    render(<RecordsPage />);
    const date = screen.getByLabelText("날짜 선택");
    expect(date).toHaveClass("native-date-field", "min-w-0", "max-w-full");
    expect(date.closest("label")).toHaveClass("native-date-shell", "overflow-hidden");

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "수기 기록 추가" }));
    const recordedAt = screen.getByLabelText("기록 시각");
    expect(recordedAt).toHaveClass("native-date-field", "min-w-0", "max-w-full");
    expect(recordedAt.closest("label")).toHaveClass("native-date-shell", "overflow-hidden");
    await user.selectOptions(screen.getByRole("combobox", { name: "기록 종류" }), "SLEEP");
    const sleepStartedAt = screen.getByLabelText("수면 시작 시각");
    const sleepEndedAt = screen.getByLabelText("수면 종료 시각");
    expect(sleepStartedAt).toHaveClass("native-date-field", "min-w-0", "max-w-full");
    expect(sleepEndedAt).toHaveClass("native-date-field", "min-w-0", "max-w-full");
    expect(sleepStartedAt.closest("label")).toHaveClass("native-date-shell", "overflow-hidden");
    expect(sleepEndedAt.closest("label")).toHaveClass("native-date-shell", "overflow-hidden");
  });
});
