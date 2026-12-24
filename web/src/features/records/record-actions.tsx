"use client";

import { useState, type FormEvent } from "react";
import { deleteCareEvent, updateCareEvent, type CareEventUpdate, type TimelineEvent } from "@/lib/api";

function localDateTime(instant: string) {
  const date = new Date(instant);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export function careLabel(event: TimelineEvent) {
  if (event.eventType === "FEEDING") return "분유";
  if (event.eventType === "SLEEP") return "수면";
  if (event.eventType === "VOMIT") return "토함";
  if (event.diaperType === "BOTH") return "대소변";
  return event.diaperType === "PEE" ? "소변" : "대변";
}

export function RecordActions({ familyId, event, onChanged }: {
  familyId: string;
  event: TimelineEvent;
  onChanged: () => void;
}) {
  const [mode, setMode] = useState<"NONE" | "EDIT" | "DELETE">("NONE");
  const [occurredAt, setOccurredAt] = useState(() => localDateTime(event.occurredAt));
  const [endedAt, setEndedAt] = useState(() => event.endedAt ? localDateTime(event.endedAt) : "");
  const [amount, setAmount] = useState(() => String(event.amountMl ?? ""));
  const [diaperType, setDiaperType] = useState(event.diaperType ?? "PEE");
  const [burp, setBurp] = useState<"" | "yes" | "no">(event.burped == null ? "" : event.burped ? "yes" : "no");
  const [memo, setMemo] = useState(event.memo ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = careLabel(event);

  async function save(formEvent: FormEvent<HTMLFormElement>) {
    formEvent.preventDefault();
    if (busy) return;
    setError(null);
    let input: CareEventUpdate;
    const note = memo.trim() || null;
    if (event.eventType === "FEEDING") {
      const amountMl = Number(amount);
      if (!Number.isInteger(amountMl) || amountMl < 1 || amountMl > 2000) {
        setError("분유량을 1~2000ml 사이로 입력해 주세요.");
        return;
      }
      input = { occurredAt: new Date(occurredAt).toISOString(), amountMl, burped: burp ? burp === "yes" : null, memo: note };
    } else if (event.eventType === "DIAPER") {
      input = { occurredAt: new Date(occurredAt).toISOString(), diaperType, memo: note };
    } else if (event.eventType === "VOMIT") {
      input = { occurredAt: new Date(occurredAt).toISOString(), memo: note };
    } else {
      const startedAt = new Date(occurredAt).toISOString();
      const end = endedAt ? new Date(endedAt).toISOString() : undefined;
      if (end && end <= startedAt) {
        setError("수면 종료 시각은 시작 시각보다 늦어야 해요.");
        return;
      }
      input = { startedAt, endedAt: end ?? null, memo: note };
    }
    setBusy(true);
    try {
      await updateCareEvent(familyId, event.id, input);
      setMode("NONE");
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "기록을 수정하지 못했어요.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await deleteCareEvent(familyId, event.id);
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "기록을 삭제하지 못했어요.");
      setBusy(false);
    }
  }

  return <div className="mt-3 border-t border-line pt-3">
    {mode === "NONE" && <div className="flex gap-2">
      <button type="button" className="action min-h-10 flex-1" aria-label={`${event.childName} ${label} 수정`} onClick={() => setMode("EDIT")}>수정</button>
      <button type="button" className="action min-h-10 flex-1 text-accent-deep" aria-label={`${event.childName} ${label} 삭제`} onClick={() => setMode("DELETE")}>삭제</button>
    </div>}
    {mode === "EDIT" && <form className="space-y-3" onSubmit={save}>
      <label className="native-date-shell block min-w-0 overflow-hidden text-sm font-bold">{event.eventType === "SLEEP" ? "수면 시작 시각" : "기록 시각"}<input aria-label="수정 기록 시각" type="datetime-local" required className="field native-date-field mt-2 min-w-0 max-w-full" value={occurredAt} onChange={(change) => setOccurredAt(change.target.value)} /></label>
      {event.eventType === "FEEDING" && <>
        <label className="block text-sm font-bold">분유량 (ml)<input aria-label="수정 분유량 (ml)" type="number" inputMode="numeric" min="1" max="2000" required className="field mt-2" value={amount} onChange={(change) => setAmount(change.target.value)} /></label>
        <label className="block text-sm font-bold">트림 여부<select className="field mt-2" value={burp} onChange={(change) => setBurp(change.target.value as typeof burp)}><option value="">선택 안 함</option><option value="yes">트림 완료</option><option value="no">트림 미완료</option></select></label>
      </>}
      {event.eventType === "DIAPER" && <label className="block text-sm font-bold">대소변 종류<select className="field mt-2" value={diaperType} onChange={(change) => setDiaperType(change.target.value as typeof diaperType)}><option value="PEE">소변</option><option value="POOP">대변</option><option value="BOTH">소변 · 대변 모두</option></select></label>}
      {event.eventType === "SLEEP" && <label className="native-date-shell block min-w-0 overflow-hidden text-sm font-bold">수면 종료 시각 <span className="font-normal text-ink-muted">(비우면 수면 중)</span><input aria-label="수정 수면 종료 시각" type="datetime-local" min={occurredAt} className="field native-date-field mt-2 min-w-0 max-w-full" value={endedAt} onChange={(change) => setEndedAt(change.target.value)} /></label>}
      <label className="block text-sm font-bold">메모<textarea aria-label="수정 메모" maxLength={1000} className="field mt-2 min-h-20 resize-none" value={memo} onChange={(change) => setMemo(change.target.value)} /></label>
      {error && <p role="alert" className="text-sm text-accent-deep">{error}</p>}
      <div className="grid grid-cols-2 gap-2"><button type="button" className="action" disabled={busy} onClick={() => setMode("NONE")}>취소</button><button className="action primary" disabled={busy}>{busy ? "저장 중…" : "수정 저장"}</button></div>
    </form>}
    {mode === "DELETE" && <div className="space-y-3"><p className="text-sm font-semibold">정말 삭제할까요? 이 작업은 되돌릴 수 없어요.</p>{error && <p role="alert" className="text-sm text-accent-deep">{error}</p>}<div className="grid grid-cols-2 gap-2"><button type="button" className="action" disabled={busy} onClick={() => setMode("NONE")}>취소</button><button type="button" className="action bg-accent-deep text-white" disabled={busy} onClick={() => void remove()}>{busy ? "삭제 중…" : <span aria-label="삭제 확정">삭제 확정</span>}</button></div></div>}
  </div>;
}
