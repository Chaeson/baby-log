import type { ChildAccent, DashboardSnapshot } from "./dashboard";
import { authHeaders } from "./auth";

// Browsers use a same-origin Next.js rewrite locally. This avoids local-port blocking
// in embedded/mobile browsers while production may still provide an absolute API URL.
export const API_BASE_URL = (process.env.NEXT_PUBLIC_API_BASE_URL || "/backend").replace(/\/$/, "");
export const FAMILY_STORAGE_KEY = "twinlog:family:v1";
export const ZONE_ID = "Asia/Seoul";
// Lambda cold starts should stay well below this limit. A longer timeout would
// hide a failed invocation and increase the chance of duplicate care records.
export const API_REQUEST_TIMEOUT_MS = 15_000;

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (init.signal?.aborted) controller.abort();
  init.signal?.addEventListener("abort", cancel, { once: true });
  const timeout = setTimeout(cancel, path.endsWith("/ai/answers") ? 30_000 : API_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${API_BASE_URL}/api/v1${path}`, {
      ...init,
      headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), ...authHeaders(), ...init.headers },
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) {
      const problem = await response.json().catch(() => null) as { detail?: unknown } | null;
      const messages: Record<number, string> = {
        401: "로그인이 만료됐어요. 새로고침 후 다시 로그인해 주세요.",
        412: path.endsWith("/ai/answers") ? "설정 → AI · 음성 동의 및 계정 관리에서 가족 대표의 가족 AI 허용과 본인의 개인 AI 동의를 확인해 주세요." : "설정에서 음성 전송 동의를 확인해 주세요.",
        423: "탈퇴 요청으로 계정 이용이 중지됐어요.",
        403: "이 가족의 기록에 접근할 권한이 없어요.",
        429: problem?.detail === "오늘 이용 횟수를 모두 사용했어요. 한국 시간 자정에 초기화돼요." ? problem.detail : "요청이 많아요. 잠시 후 다시 시도해 주세요.",
        400: "입력 내용과 날짜 범위를 확인해 주세요.",
        404: "가족 또는 기록을 찾지 못했어요. 가족 연결을 확인해 주세요.",
        409: "다른 보호자가 상태를 변경했을 수 있어요. 새로고침 후 확인해 주세요.",
      };
      const isAiAnswerRequest = /^\/families\/[^/]+\/ai\/answers$/.test(path);
      const isVoiceRecordRequest = /^\/families\/[^/]+\/(voice\/parse|care-batches)$/.test(path);
      const isCameraRequest = /^\/families\/[^/]+\/cameras(?:\/[^/]+)?$/.test(path);
      const safeDetail = typeof problem?.detail === "string" ? problem.detail.trim() : "";
      const detail = ([503,429].includes(response.status) && isAiAnswerRequest) || ([400, 409].includes(response.status) && (isVoiceRecordRequest || isCameraRequest)) ? safeDetail : "";
      throw new ApiError(detail || messages[response.status] || "서버에서 요청을 처리하지 못했어요. 잠시 후 다시 확인해 주세요.", response.status);
    }
    if (response.status === 204) return undefined as T;
    return await response.json() as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (init.signal?.aborted) throw error;
    if (path.endsWith("/ai/answers")) throw new ApiError("답변을 받지 못했어요. 잠시 후 다시 질문해 주세요.", 0);
    throw new ApiError(["POST", "PATCH", "DELETE"].includes(init.method ?? "")
      ? "저장 결과를 확인하지 못했어요. 다시 누르기 전에 기록을 새로고침해 주세요."
      : "서버에 연결하지 못했어요. 서버 실행 상태를 확인하고 다시 시도해 주세요.", 0);
  } finally {
    clearTimeout(timeout);
    init.signal?.removeEventListener("abort", cancel);
  }
}

export type Family = { id: string; name: string };
export type Child = { id: string; name: string; nickname?: string | null; birthOrder: number; birthDate?: string | null };
export type ChildInput = { name: string; birthOrder: number; birthDate?: string };
type TodayResponse = {
  familyId: string; date: string; generatedAt: string;
  children: {
    childId: string; name: string; nickname?: string; birthOrder: number;
    feedingTotalMl: number; feedingCount: number; peeCount: number; poopCount: number; sleepMinutes: number;
    currentState: DashboardSnapshot["children"][number]["currentState"];
  }[];
};

export function toDashboard(response: TodayResponse, familyName: string): DashboardSnapshot {
  const accents: ChildAccent[] = ["apricot", "sage", "sky", "lilac"];
  return {
    date: response.date, generatedAt: response.generatedAt, familyName,
    children: response.children.map((child) => ({
      childId: child.childId, name: child.name, nickname: child.nickname,
      accent: accents[(child.birthOrder - 1) % accents.length],
      feeding: { totalMl: child.feedingTotalMl, count: child.feedingCount },
      diaper: { pee: child.peeCount, poop: child.poopCount },
      sleep: { totalMinutes: child.sleepMinutes, isSleeping: child.currentState.sleep.status === "SLEEPING", startedAt: child.currentState.sleep.since ?? undefined },
      currentState: child.currentState,
    })),
  };
}

export async function loadWorkspace(familyId: string, signal?: AbortSignal) {
  const id = encodeURIComponent(familyId);
  const [family, today, formulaInventory] = await Promise.all([
    request<Family>(`/families/${id}`, { signal }),
    request<TodayResponse>(`/families/${id}/dashboard/today?zoneId=${ZONE_ID}`, { signal }),
    loadFormulaInventory(familyId, signal),
  ]);
  return { family, dashboard: toDashboard(today, family.name), formulaInventory };
}

export const setupFamily = (name: string, children: ChildInput[]) =>
  request<{ family: Family; children: Child[] }>("/families/setup", { method: "POST", body: JSON.stringify({ name, children }) });
export const loadChildren = (familyId: string, signal?: AbortSignal) =>
  request<Child[]>(`/families/${encodeURIComponent(familyId)}/children`, { signal });
export const updateChildBirthDate = (familyId: string, childId: string, birthDate: string | null) =>
  request<Child>(`/families/${encodeURIComponent(familyId)}/children/${encodeURIComponent(childId)}`, { method: "PATCH", body: JSON.stringify({ birthDate }) });

export type CareCommand =
  | { type: "FEEDING"; childId: string; amountMl: number; occurredAt?: string; burped?: boolean; memo?: string }
  | { type: "DIAPER"; childId: string; diaperType: "PEE" | "POOP" | "BOTH"; occurredAt?: string; memo?: string }
  | { type: "VOMIT"; childId: string; occurredAt?: string; memo?: string }
  | { type: "SLEEP_START"; childId: string; startedAt?: string; endedAt?: string; memo?: string }
  | { type: "SLEEP_END"; sleepId: string; endedAt?: string };

export type CareRecord = { id: string; childId: string };

export function recordCare(command: CareCommand) {
  if (command.type === "SLEEP_END") {
    const body = command.endedAt ? { endedAt: command.endedAt } : {};
    return request<CareRecord>(`/events/sleeps/${encodeURIComponent(command.sleepId)}/end`, { method: "POST", body: JSON.stringify(body) });
  }
  const paths = { FEEDING: "feedings", DIAPER: "diapers", VOMIT: "vomits", SLEEP_START: "sleeps/start" };
  const { type, ...body } = command;
  return request<CareRecord>(`/events/${paths[type]}`, { method: "POST", body: JSON.stringify(body) });
}

export type TimelineEvent = {
  id: string; childId: string; childName: string;
  eventType: "FEEDING" | "DIAPER" | "SLEEP" | "VOMIT";
  occurredAt: string; startedAt: string | null; endedAt: string | null;
  amountMl: number | null; diaperType: "PEE" | "POOP" | "BOTH" | null; memo: string | null; burped: boolean | null;
};
export type Timeline = { familyId: string; from: string; to: string; events: TimelineEvent[] };
export const loadTimeline = (familyId: string, from: string, to: string, signal?: AbortSignal) =>
  request<Timeline>(`/families/${encodeURIComponent(familyId)}/events?${new URLSearchParams({ from, to })}`, { signal });

export type CareEventUpdate = {
  occurredAt?: string; startedAt?: string; endedAt?: string | null;
  amountMl?: number; burped?: boolean | null; diaperType?: "PEE" | "POOP" | "BOTH"; memo?: string | null;
};
export const updateCareEvent = (familyId: string, eventId: string, input: CareEventUpdate) =>
  request<TimelineEvent>(`/families/${encodeURIComponent(familyId)}/events/${encodeURIComponent(eventId)}`, { method: "PATCH", body: JSON.stringify(input) });
export const deleteCareEvent = (familyId: string, eventId: string) =>
  request<void>(`/families/${encodeURIComponent(familyId)}/events/${encodeURIComponent(eventId)}`, { method: "DELETE" });

export type DailyInsight = { date: string; ageDays: number | null; feedingTotalMl: number; feedingCount: number; sleepMinutes: number; daySleepMinutes: number; nightSleepMinutes: number; peeCount: number; poopCount: number };
export type ChildInsight = {
  childId: string; name: string; birthOrder: number; recordedDays: number;
  averageDailyFeedingMl: number; averageFeedingMl: number | null; minFeedingMl: number | null; maxFeedingMl: number | null;
  averageFeedingIntervalMinutes: number | null; averageDailySleepMinutes: number; averageDailyDaySleepMinutes: number; averageDailyNightSleepMinutes: number; longestSleepMinutes: number | null;
  averageDailyPeeCount: number; averageDailyPoopCount: number; days: DailyInsight[];
};
export type Insights = { from: string; to: string; generatedAt: string; children: ChildInsight[] };
export const loadInsights = (familyId: string, days: number, signal?: AbortSignal) =>
  request<Insights>(`/families/${encodeURIComponent(familyId)}/insights?${new URLSearchParams({ days: String(days), zoneId: ZONE_ID })}`, { signal });

export type LiveAiAnswer = { answer: string; sources: string[]; mode?: "local" | "low" | "medium" | "high" };
export type AiTurn = { at: number; question: string; answer: string };
export function loadAiTurns(familyId: string, childId: string | null, signal: AbortSignal) {
  const query = childId ? "?childId=" + encodeURIComponent(childId) : "";
  return request<{ turns: AiTurn[] }>(`/families/${encodeURIComponent(familyId)}/ai/answers${query}`, { signal });
}
export type LiveAiQuestion = { scope: "CHILD" | "FAMILY"; childId?: string; question: string; days?: number };
export const askLiveAi = (familyId: string, input: LiveAiQuestion) =>
  request<LiveAiAnswer>(`/families/${encodeURIComponent(familyId)}/ai/answers`, { method: "POST", body: JSON.stringify(input) });

export type FormulaProduct = {
  id: string; name: string; canWeightG: number; scoopWeightG: number; waterMlPerScoop: number;
};
export type FormulaCan = {
  id: string; product: FormulaProduct; startedAt: string; startingWeightG: number;
  estimatedUsedG: number; estimatedRemainingG: number; todayEstimatedUsedG: number;
};
export type FormulaInventory = { activeCan: FormulaCan | null };
export const loadFormulaInventory = (familyId: string, signal?: AbortSignal) =>
  request<FormulaInventory>(`/families/${encodeURIComponent(familyId)}/formula-inventory?zoneId=${ZONE_ID}`, { signal });

export type HealthRecord = {
  id: string; childId: string; childName: string; type: "TEMPERATURE" | "MEDICATION" | "SYMPTOM";
  occurredAt: string; temperatureC?: number | null; site?: string | null; name?: string | null;
  dose?: number | null; doseUnit?: string | null; category?: string | null; memo?: string | null;
};
export type HealthHistory = { familyId: string; from: string; to: string; records: HealthRecord[] };
export const loadHealthRecords = (familyId: string, from: string, to: string, signal?: AbortSignal) =>
  request<HealthHistory>(`/families/${encodeURIComponent(familyId)}/health-records?${new URLSearchParams({ from, to })}`, { signal });

export type GrowthMeasurement = {
  id: string; childId: string; childName: string; measuredOn: string; ageDays: number | null;
  weightKg?: number | null; heightCm?: number | null; headCircumferenceCm?: number | null;
};
export type GrowthHistory = { familyId: string; childId: string; measurements: GrowthMeasurement[] };
export const loadGrowthHistory = (familyId: string, childId: string, signal?: AbortSignal) =>
  request<GrowthHistory>(`/families/${encodeURIComponent(familyId)}/growth-measurements?${new URLSearchParams({ childId })}`, { signal });

export type SupplementReminder = { id: string; name: string; times: string[]; enabled: boolean };
export type ChildNotificationSettings = {
  feeding: { enabled: boolean; intervalMinutes: number };
  health: { pee: boolean; poop: boolean };
  supplements: SupplementReminder[];
};
export type NotificationSettings = {
  familyId: string;
  pushAvailable: boolean;
  children: Record<string, ChildNotificationSettings>;
};
export const loadNotificationSettings = (familyId: string, signal?: AbortSignal) =>
  request<NotificationSettings>(`/families/${encodeURIComponent(familyId)}/notification-settings`, { signal });
export const saveNotificationSettings = (familyId: string, children: NotificationSettings["children"]) =>
  request<NotificationSettings>(`/families/${encodeURIComponent(familyId)}/notification-settings`, { method: "PUT", body: JSON.stringify({ children }) });
export const registerPushDevice = (familyId: string, input: { deviceId: string; token: string; platform: string }) =>
  request<{ enabled: boolean; registered: boolean }>(`/families/${encodeURIComponent(familyId)}/push-devices`, { method: "POST", body: JSON.stringify(input) });
