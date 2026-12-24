"use client";

import { useState, type FormEvent } from "react";
import type { ChildDashboard } from "@/lib/dashboard";
import { recordCare } from "@/lib/api";

type ManualKind = "FEEDING" | "DIAPER" | "SLEEP" | "VOMIT";
type Burp = "" | "yes" | "no";

function localDateTime(date = new Date()) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export function ManualRecordForm({ childSummaries, onSaved }: {
  childSummaries: ChildDashboard[];
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [childId, setChildId] = useState(childSummaries[0]?.childId ?? "");
  const [kind, setKind] = useState<ManualKind>("FEEDING");
  const [occurredAt, setOccurredAt] = useState(() => localDateTime());
  const [sleepStartedAt, setSleepStartedAt] = useState(() => localDateTime(new Date(Date.now() - 60 * 60_000)));
  const [sleepEndedAt, setSleepEndedAt] = useState(() => localDateTime());
  const [amount, setAmount] = useState("");
  const [diaperType, setDiaperType] = useState<"PEE" | "POOP" | "BOTH">("PEE");
  const [burp, setBurp] = useState<Burp>("");
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (childSummaries.length === 0) return null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setMessage(null);
    setError(null);

    let command;
    let label: string;
    const note = memo.trim() || undefined;
    if (kind === "FEEDING") {
      const amountMl = Number(amount);
      if (!Number.isInteger(amountMl) || amountMl < 1 || amountMl > 2000) {
        setError("분유량을 1~2000ml 사이로 입력해 주세요.");
        return;
      }
      command = {
        type: "FEEDING" as const, childId, amountMl,
        occurredAt: new Date(occurredAt).toISOString(),
        ...(burp ? { burped: burp === "yes" } : {}),
        ...(note ? { memo: note } : {}),
      };
      label = "분유";
    } else if (kind === "DIAPER") {
      const recordedDiaperType = diaperType === "POOP" ? "BOTH" : diaperType;
      command = {
        type: "DIAPER" as const, childId, diaperType: recordedDiaperType,
        occurredAt: new Date(occurredAt).toISOString(),
        ...(note ? { memo: note } : {}),
      };
      label = recordedDiaperType === "PEE" ? "소변" : "대소변";
    } else if (kind === "VOMIT") {
      command = { type: "VOMIT" as const, childId, occurredAt: new Date(occurredAt).toISOString(), ...(note ? { memo: note } : {}) };
      label = "토함";
    } else {
      const startedAt = new Date(sleepStartedAt).toISOString();
      const endedAt = new Date(sleepEndedAt).toISOString();
      if (endedAt <= startedAt) {
        setError("수면 종료 시각은 시작 시각보다 늦어야 해요.");
        return;
      }
      command = {
        type: "SLEEP_START" as const, childId, startedAt, endedAt,
        ...(note ? { memo: note } : {}),
      };
      label = "수면";
    }

    setBusy(true);
    try {
      await recordCare(command);
      setMessage(`${label} 기록을 저장했어요.`);
      setAmount("");
      setMemo("");
      setBurp("");
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "기록을 저장하지 못했어요.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel space-y-4" aria-label="수기 기록">
    <div className="flex items-start justify-between gap-3">
      <div><h2 className="font-bold">직접 기록하기</h2><p className="mt-1 text-sm text-ink-muted">놓친 기록을 실제 발생 시각으로 추가할 수 있어요.</p></div>
      <button type="button" className="action shrink-0" aria-expanded={open} onClick={() => { setOpen((value) => !value); setMessage(null); setError(null); }}>
        {open ? "닫기" : "수기 기록 추가"}
      </button>
    </div>
    {open && <form className="space-y-4 rounded-2xl border border-line p-4" onSubmit={submit}>
      <div className="grid grid-cols-2 gap-3">
        <label className="text-sm font-bold">기록할 아이<select aria-label="기록할 아이" className="field mt-2" value={childId} onChange={(event) => setChildId(event.target.value)}>{childSummaries.map((child) => <option key={child.childId} value={child.childId}>{child.name}</option>)}</select></label>
        <label className="text-sm font-bold">기록 종류<select aria-label="기록 종류" className="field mt-2" value={kind} onChange={(event) => { setKind(event.target.value as ManualKind); setMessage(null); setError(null); }}><option value="FEEDING">분유</option><option value="DIAPER">대소변</option><option value="SLEEP">수면</option><option value="VOMIT">토함</option></select></label>
      </div>

      {kind === "SLEEP" ? <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <label className="native-date-shell min-w-0 overflow-hidden text-sm font-bold">수면 시작 시각<input aria-label="수면 시작 시각" type="datetime-local" required className="field native-date-field mt-2 min-w-0 max-w-full" value={sleepStartedAt} onChange={(event) => setSleepStartedAt(event.target.value)} /></label>
        <label className="native-date-shell min-w-0 overflow-hidden text-sm font-bold">수면 종료 시각<input aria-label="수면 종료 시각" type="datetime-local" required className="field native-date-field mt-2 min-w-0 max-w-full" min={sleepStartedAt} value={sleepEndedAt} onChange={(event) => setSleepEndedAt(event.target.value)} /></label>
      </div> : <label className="native-date-shell block min-w-0 overflow-hidden text-sm font-bold">기록 시각<input aria-label="기록 시각" type="datetime-local" required className="field native-date-field mt-2 min-w-0 max-w-full" value={occurredAt} onChange={(event) => setOccurredAt(event.target.value)} /></label>}

      {kind === "FEEDING" && <>
        <label className="block text-sm font-bold">분유량 (ml)<input aria-label="분유량 (ml)" type="number" inputMode="numeric" min="1" max="2000" required className="field mt-2" value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
        <fieldset><legend className="text-sm font-bold">트림 여부 <span className="font-normal text-ink-muted">(선택)</span></legend><div className="mt-2 grid grid-cols-2 gap-2">
          <label className="flex min-h-12 items-center gap-2 rounded-2xl border border-line px-3 text-sm font-semibold"><input type="radio" name="manual-burp" checked={burp === "yes"} onChange={() => setBurp("yes")} />트림 했어요</label>
          <label className="flex min-h-12 items-center gap-2 rounded-2xl border border-line px-3 text-sm font-semibold"><input type="radio" name="manual-burp" checked={burp === "no"} onChange={() => setBurp("no")} />트림 안 했어요</label>
        </div></fieldset>
      </>}

      {kind === "DIAPER" && <label className="block text-sm font-bold">대소변 종류<select className="field mt-2" value={diaperType} onChange={(event) => setDiaperType(event.target.value as typeof diaperType)}><option value="PEE">소변</option><option value="POOP">대변 (소변 함께 기록)</option><option value="BOTH">소변 · 대변 모두</option></select></label>}

      <label className="block text-sm font-bold">메모 <span className="font-normal text-ink-muted">(선택)</span><textarea aria-label="육아 기록 메모" maxLength={1000} className="field mt-2 min-h-20 resize-none" value={memo} onChange={(event) => setMemo(event.target.value)} /></label>
      {error && <p role="alert" className="text-sm text-accent-deep">{error}</p>}
      {message && <p role="status" className="text-sm font-semibold">{message}</p>}
      <button className="action primary w-full" disabled={busy}>{busy ? "저장 중…" : `${kind === "FEEDING" ? "분유" : kind === "DIAPER" ? "대소변" : kind === "VOMIT" ? "토함" : "수면"} 기록 저장`}</button>
    </form>}
  </section>;
}
