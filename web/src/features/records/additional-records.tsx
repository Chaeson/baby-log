"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ChildDashboard } from "@/lib/dashboard";
import { loadGrowthHistory, loadHealthRecords, request, type GrowthMeasurement, type HealthRecord } from "@/lib/api";
import { recordTime, seoulDate } from "@/lib/dates";

type Panel = "NONE" | "HEALTH" | "GROWTH";
type HealthKind = "TEMPERATURE" | "MEDICATION" | "SYMPTOM";

export function AdditionalRecords({ familyId, childSummaries, from, to }: {
  familyId: string; childSummaries: ChildDashboard[]; from: string; to: string;
}) {
  const [panel, setPanel] = useState<Panel>("NONE");
  const [childId, setChildId] = useState(childSummaries[0]?.childId ?? "");
  const [kind, setKind] = useState<HealthKind>("TEMPERATURE");
  const [healthRevision, setHealthRevision] = useState(0);
  const [growthRevision, setGrowthRevision] = useState(0);
  const [health, setHealth] = useState<HealthRecord[]>([]);
  const [growth, setGrowth] = useState<GrowthMeasurement[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const saving = useRef(false);

  const childOptions = useMemo(() => childSummaries.map((child) => ({ id: child.childId, name: child.name })), [childSummaries]);

  useEffect(() => {
    const controller = new AbortController();
    void loadHealthRecords(familyId, from, to, controller.signal).then((result) => setHealth(result.records), () => {});
    return () => controller.abort();
  }, [familyId, from, to, healthRevision]);

  useEffect(() => {
    if (!childId) return;
    const controller = new AbortController();
    void loadGrowthHistory(familyId, childId, controller.signal).then((result) => setGrowth(result.measurements), () => {});
    return () => controller.abort();
  }, [familyId, childId, growthRevision]);

  async function submitHealth(form: HTMLFormElement) {
    if (saving.current) return;
    const values = new FormData(form);
    const memo = String(values.get("memo") ?? "").trim() || undefined;
    let path: string;
    let body: Record<string, unknown> = { childId, memo };
    if (kind === "TEMPERATURE") {
      path = "temperatures";
      body = { ...body, temperatureC: Number(values.get("temperatureC")), site: values.get("site") };
    } else if (kind === "MEDICATION") {
      path = "medications";
      body = { ...body, name: values.get("medicationName"), dose: Number(values.get("dose")), doseUnit: values.get("doseUnit") };
    } else {
      path = "symptoms";
      body = { ...body, category: values.get("category") };
    }
    saving.current = true; setBusy(true); setMessage(null);
    try {
      await request(`/families/${familyId}/health/${path}`, { method: "POST", body: JSON.stringify(body) });
      form.reset(); setHealthRevision((value) => value + 1); setMessage("건강 기록을 저장했어요.");
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : "건강 기록을 저장하지 못했어요."); }
    finally { saving.current = false; setBusy(false); }
  }

  async function submitGrowth(form: HTMLFormElement) {
    if (saving.current) return;
    const values = new FormData(form);
    const optionalNumber = (name: string) => {
      const value = String(values.get(name) ?? "");
      return value ? Number(value) : undefined;
    };
    const weightKg = optionalNumber("weightKg");
    const heightCm = optionalNumber("heightCm");
    const headCircumferenceCm = optionalNumber("headCircumferenceCm");
    if (weightKg == null && heightCm == null && headCircumferenceCm == null) {
      setMessage("몸무게, 키, 머리둘레 중 하나 이상 입력해 주세요.");
      return;
    }
    saving.current = true; setBusy(true); setMessage(null);
    try {
      await request(`/families/${familyId}/growth-measurements`, {
        method: "POST", body: JSON.stringify({
          childId, measuredOn: values.get("measuredOn"), weightKg, heightCm, headCircumferenceCm,
        }),
      });
      setGrowthRevision((value) => value + 1); setMessage("성장 기록을 저장했어요.");
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : "성장 기록을 저장하지 못했어요."); }
    finally { saving.current = false; setBusy(false); }
  }

  if (childSummaries.length === 0) return null;
  return <section className="panel space-y-4" aria-label="추가 기록">
    <div>
      <h2 className="font-bold">건강 · 성장 기록</h2>
      <p className="mt-1 text-sm text-ink-muted">진단이 아닌 보호자 기록용이며, 이상 증상은 의료진과 상의하세요.</p>
    </div>
    <div className="grid grid-cols-2 gap-2">
      <button type="button" className="action" aria-pressed={panel === "HEALTH"} onClick={() => setPanel(panel === "HEALTH" ? "NONE" : "HEALTH")}>건강 기록</button>
      <button type="button" className="action" aria-pressed={panel === "GROWTH"} onClick={() => setPanel(panel === "GROWTH" ? "NONE" : "GROWTH")}>성장 기록</button>
    </div>
    {panel !== "NONE" && <label className="block text-sm font-bold">아이<select className="field mt-2" value={childId} onChange={(event) => setChildId(event.target.value)}>{childOptions.map((child) => <option key={child.id} value={child.id}>{child.name}</option>)}</select></label>}
    {panel === "HEALTH" && <form className="space-y-3 rounded-2xl border border-line p-4" onSubmit={(event) => { event.preventDefault(); void submitHealth(event.currentTarget); }}>
      <label className="block text-sm font-bold">종류<select className="field mt-2" value={kind} onChange={(event) => setKind(event.target.value as HealthKind)}><option value="TEMPERATURE">체온</option><option value="MEDICATION">투약 · 영양제</option><option value="SYMPTOM">증상</option></select></label>
      {kind === "TEMPERATURE" && <div className="grid grid-cols-2 gap-3">
        <label className="text-sm font-bold">체온 (℃)<input aria-label="체온" name="temperatureC" type="number" inputMode="decimal" min="30" max="45" step="0.1" required className="field mt-2" /></label>
        <label className="text-sm font-bold">측정 부위<select name="site" className="field mt-2"><option value="EAR">귀</option><option value="FOREHEAD">이마</option><option value="ARMPIT">겨드랑이</option><option value="OTHER">기타</option></select></label>
      </div>}
      {kind === "MEDICATION" && <div className="space-y-3">
        <label className="block text-sm font-bold">약 · 영양제 이름<input name="medicationName" required maxLength={100} className="field mt-2" placeholder="예: 비타민 D" /></label>
        <div className="grid grid-cols-2 gap-3"><label className="text-sm font-bold">투약 · 섭취량<input name="dose" type="number" min="0.001" step="0.001" required className="field mt-2" /></label><label className="text-sm font-bold">단위<select name="doseUnit" className="field mt-2"><option value="ML">ml</option><option value="MG">mg</option><option value="TABLET">정</option><option value="DROP">방울</option><option value="OTHER">기타</option></select></label></div>
      </div>}
      {kind === "SYMPTOM" && <label className="block text-sm font-bold">증상<input name="category" required maxLength={100} className="field mt-2" placeholder="예: 기침, 콧물" /></label>}
      <label className="block text-sm font-bold">메모<textarea aria-label="건강 메모" name="memo" maxLength={1000} className="field mt-2 min-h-20 resize-none" /></label>
      <button className="action primary w-full" disabled={busy}>{kind === "TEMPERATURE" ? "체온" : kind === "MEDICATION" ? "투약 · 영양제" : "증상"} 기록하기</button>
    </form>}
    {panel === "GROWTH" && <form className="space-y-3 rounded-2xl border border-line p-4" onSubmit={(event) => { event.preventDefault(); void submitGrowth(event.currentTarget); }}>
      <label className="native-date-shell block min-w-0 overflow-hidden text-sm font-bold">측정일<input name="measuredOn" type="date" required max={seoulDate()} defaultValue={seoulDate()} className="field native-date-field mt-2 min-w-0 max-w-full" /></label>
      <div className="grid grid-cols-2 gap-3">
        <label className="text-sm font-bold">몸무게 (kg)<input aria-label="몸무게" name="weightKg" type="number" inputMode="decimal" min="0.1" max="50" step="0.001" className="field mt-2" /></label>
        <label className="text-sm font-bold">키 (cm)<input aria-label="키" name="heightCm" type="number" inputMode="decimal" min="20" max="150" step="0.01" className="field mt-2" /></label>
        <label className="col-span-2 text-sm font-bold">머리둘레 (cm)<input aria-label="머리둘레" name="headCircumferenceCm" type="number" inputMode="decimal" min="20" max="80" step="0.01" className="field mt-2" /></label>
      </div>
      <button className="action primary w-full" disabled={busy}>성장 기록하기</button>
      <p className="text-xs text-ink-muted">현재는 원 측정값만 저장하며 성장 백분위는 표시하지 않아요.</p>
    </form>}
    {message && <p role="status" className="text-sm">{message}</p>}
    {panel === "HEALTH" && health.length > 0 && <ul className="space-y-2">{health.map((record) => <li key={record.id} className="rounded-xl bg-canvas p-3 text-sm"><strong>{record.childName} · {healthLabel(record)}</strong><span className="ml-2 text-ink-muted">{recordTime(record.occurredAt)}</span>{record.memo && <p className="mt-1">{record.memo}</p>}</li>)}</ul>}
    {panel === "GROWTH" && growth.length > 0 && <ul className="space-y-2">{growth.map((record) => <li key={record.id} className="rounded-xl bg-canvas p-3 text-sm"><strong>{record.measuredOn}{record.ageDays ? ` · D+${record.ageDays}` : ""}</strong><p className="mt-1 text-ink-muted">{[record.weightKg && `${record.weightKg}kg`, record.heightCm && `${record.heightCm}cm`, record.headCircumferenceCm && `머리 ${record.headCircumferenceCm}cm`].filter(Boolean).join(" · ")}</p></li>)}</ul>}
  </section>;
}

function healthLabel(record: HealthRecord) {
  if (record.type === "TEMPERATURE") return `체온 ${record.temperatureC}℃`;
  if (record.type === "MEDICATION") return `${record.name} ${record.dose}${record.doseUnit?.toLowerCase()}`;
  return record.category ?? "증상";
}
