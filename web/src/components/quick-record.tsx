"use client";

import { useEffect, useRef, useState } from "react";
import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { request } from "@/lib/api";
import type { DashboardSnapshot } from "@/lib/dashboard";

const labels = { feeding: "분유", pee: "소변", poop: "대변", sleep: "수면" };
type Kind = keyof typeof labels;
// childId is set when the widget that opened the record was set up for one child.
type Draft = { kind: Kind | "choose"; amount?: number; childId?: string };
type Child = DashboardSnapshot["children"][number];
const MAX_FEEDING_ML = 2000;
const bridge = registerPlugin<{
  take(): Promise<Draft | undefined>;
  /** Shares only names and IDs with the widget, so its settings can offer a child to pick. */
  setChildren(options: { children: { id: string; name: string }[] }): Promise<void>;
  addListener(event: "ready", handler: () => void): Promise<PluginListenerHandle>;
}>("QuickRecord");

export function QuickRecord({ familyId, babies, refresh }: {
  familyId: string; babies: Child[]; refresh: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const saving = useRef(false);
  const retry = useRef<{ event: string; requestId: string } | null>(null);

  useEffect(() => {
    if (Capacitor.getPlatform() !== "ios" || !Capacitor.isPluginAvailable("QuickRecord")) return;
    let active = true;
    async function take() {
      if (!active || saving.current) return;
      const next = await bridge.take();
      if (!active || !next || saving.current) return;
      if (next.kind !== "choose" && !Object.hasOwn(labels, next.kind)) return;
      setDraft(next);
      setAmount(next.kind === "feeding" && next.amount ? String(next.amount) : "");
      setSaved("");
      setError("");
      retry.current = null;
    }
    const listener = bridge.addListener("ready", () => void take());
    void listener.then(take);
    return () => { active = false; void listener.then(handle => handle.remove()); };
  }, []);

  useEffect(() => {
    if (draft && !dialog.current?.open) dialog.current?.showModal();
  }, [draft]);

  const widgetChildren = JSON.stringify(babies.map(child => ({ id: child.childId, name: child.name })));
  useEffect(() => {
    if (Capacitor.getPlatform() !== "ios" || !Capacitor.isPluginAvailable("QuickRecord")) return;
    // An app build from before per-child widgets has no such method; its widget then keeps offering every child.
    const share = (children: { id: string; name: string }[]) => void bridge.setChildren({ children }).catch(() => undefined);
    share(JSON.parse(widgetChildren));
    // Leaving the family (logout, disconnect) must not leave its children's names in the widget settings.
    return () => share([]);
  }, [widgetChildren]);

  if (!draft) return <dialog ref={dialog} />;
  const kind = draft.kind;
  const chosen = babies.find(child => child.childId === draft.childId);
  const targets = chosen ? [chosen] : babies;
  const invalid = kind === "feeding" && amount !== "" && (!/^\d{1,4}$/.test(amount) || +amount < 1 || +amount > MAX_FEEDING_ML);
  /** A typed amount applies to whoever is tapped; otherwise each child gets what they drank last time. */
  function feedingAmount(child: Child) {
    if (invalid) return undefined;
    return amount !== "" ? +amount : child.currentState.lastFeeding?.amountMl;
  }
  const blocked = (child: Child) => kind === "feeding" && feedingAmount(child) === undefined;
  function action(child: Child) {
    if (kind === "sleep") return child.sleep.isSleeping ? "수면 종료" : "수면 시작";
    if (kind === "feeding") return blocked(child) ? "분유" : "분유 " + feedingAmount(child) + "ml";
    return kind === "poop" ? "대변 + 소변" : "소변";
  }
  const previous = targets.length === 1 ? targets[0].currentState.lastFeeding?.amountMl : undefined;
  function hint() {
    if (invalid) return `분유량을 1~${MAX_FEEDING_ML}ml 사이로 입력해 주세요.`;
    if (kind !== "feeding" || amount !== "") return "아이를 누르면 지금 시각으로 저장해요.";
    if (targets.every(blocked)) return "이전 분유 기록이 없어요. 분유량을 입력해 주세요.";
    return "분유량을 비워 두면 이전에 먹은 양으로 저장해요.";
  }

  async function save(child: Child) {
    if (saving.current || blocked(child) || kind === "choose") return;
    saving.current = true;
    setBusy(true);
    setError("");
    const type = kind === "sleep" ? (child.sleep.isSleeping ? "SLEEP_END" : "SLEEP_START") : kind.toUpperCase();
    const event = { childId: child.childId, type, ...(kind === "feeding" ? { amountMl: feedingAmount(child) } : {}) };
    const key = JSON.stringify(event);
    try {
      if (retry.current?.event !== key) retry.current = { event: key, requestId: crypto.randomUUID() };
      await request(`/families/${familyId}/care-batches`, {
        method: "POST", body: JSON.stringify({ requestId: retry.current.requestId, events: [event] }),
      });
      setSaved(child.name + " · " + action(child) + " 기록을 저장했어요.");
      try { await refresh(); } catch { setError("저장은 완료됐어요. 최신 기록은 새로고침해 주세요."); }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "기록을 확인해 주세요.");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return <dialog ref={dialog} aria-label="빠른 기록" className="panel m-auto max-h-[80dvh] w-[min(92vw,24rem)] overflow-auto text-ink backdrop:bg-black/40"
    onCancel={e => { if (saving.current) e.preventDefault(); }}>
    <div className="space-y-4">
      <h2 className="text-xl font-bold">{chosen ? `${chosen.name} 빠른 기록` : "빠른 기록"}</h2>
      {saved ? <p role="status">{saved}</p> : !babies.length ? <p>설정에서 아이를 먼저 추가해 주세요.</p> : <>
        <div className="grid grid-cols-4 gap-1">
          {(Object.keys(labels) as Kind[]).map(k => <button key={k} disabled={busy} aria-pressed={kind === k}
            className={`action px-1 ${kind === k ? "primary" : ""}`}
            onClick={() => { setDraft({ kind: k, childId: draft.childId }); setError(""); }}>{labels[k]}</button>)}
        </div>
        {kind === "feeding" && <label className="block">분유량 (ml)
          <input className="field mt-2" inputMode="numeric" maxLength={4} placeholder={previous ? `이전 ${previous}ml` : `1~${MAX_FEEDING_ML}`} disabled={busy}
            value={amount} onChange={e => setAmount(e.target.value)} />
        </label>}
        {kind !== "choose" && <div className="grid gap-2">
          <p className="text-sm text-ink-muted">{hint()}</p>
          {targets.map(child => <button key={child.childId} className="action primary" disabled={blocked(child) || busy}
            onClick={() => void save(child)}>{child.name} · {action(child)}</button>)}
        </div>}
      </>}
      {error && <p role="alert">{error}</p>}
      <button className="action w-full" disabled={busy} onClick={() => dialog.current?.close()}>{busy ? "저장 중…" : "닫기"}</button>
    </div>
  </dialog>;
}
