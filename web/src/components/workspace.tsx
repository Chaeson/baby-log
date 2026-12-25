"use client";

import Link from "next/link";
import { QuickRecord } from "./quick-record";
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, FAMILY_STORAGE_KEY, loadWorkspace, setupFamily, request, type Family, type FormulaInventory } from "@/lib/api";
import { authHeaders } from "@/lib/auth";
import { clearCachedWorkspace, readCachedWorkspace, saveCachedWorkspace, takePreloadedWorkspace, type WorkspaceData } from "@/lib/workspace-cache";
import type { DashboardSnapshot } from "@/lib/dashboard";

type Workspace = {
  family: Family;
  dashboard: DashboardSnapshot;
  formulaInventory: FormulaInventory;
  refresh: () => Promise<void>;
  disconnect: () => void;
};
const Context = createContext<Workspace | null>(null);
// The family is gone or no longer shared with this guardian, so nothing saved for it may stay on screen.
const LOST_FAMILY_STATUSES = [403, 404];
export function useWorkspace() {
  const value = useContext(Context);
  if (!value) throw new Error("Workspace must be connected");
  return value;
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const path = usePathname()?.replace(/\/$/, "");
  const [data, setData] = useState<WorkspaceData | null>(null);
  const [loading, setLoading] = useState(true);
  // True while a dashboard saved on this device stands in for the one still loading.
  const [showingSaved, setShowingSaved] = useState(false);
  const initialLoad = useRef<Promise<WorkspaceData> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const familyIdRef = useRef<string | null>(null);
  const revision = useRef(0);
  // Counts unmounts and disconnects, after which no pending load may put a family back.
  const closures = useRef(0);
  const invalidate = useCallback(() => { revision.current++; closures.current++; }, []);

  const connect = useCallback(async (familyId: string) => {
    const version = ++revision.current;
    familyIdRef.current = familyId;
    setError(null);
    const load = takePreloadedWorkspace(familyId) ?? loadWorkspace(familyId);
    initialLoad.current = load;
    try {
      const workspace = await load;
      if (version !== revision.current) return;
      setData(workspace);
      saveCachedWorkspace(workspace);
      try { localStorage.setItem(FAMILY_STORAGE_KEY, familyId); } catch {
        setError("브라우저가 가족 연결을 기억하지 못해요. 설정에서 가족 ID를 보관해 주세요.");
      }
    } catch (cause) {
      if (version !== revision.current) return;
      setError(cause instanceof Error ? cause.message : "가족 연결에 실패했어요.");
      if (cause instanceof ApiError && LOST_FAMILY_STATUSES.includes(cause.status)) {
        clearCachedWorkspace();
        setData(null);
      }
    } finally {
      if (initialLoad.current === load) initialLoad.current = null;
      if (version === revision.current) { setLoading(false); setShowingSaved(false); }
    }
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      let id: string | null = null;
      try { id = localStorage.getItem(FAMILY_STORAGE_KEY); } catch { /* Session-only use remains available. */ }
      if (!id) { setLoading(false); return; }
      const saved = readCachedWorkspace(id);
      if (saved) { setData(saved); setShowingSaved(true); setLoading(false); }
      void connect(id);
    });
    return () => { active = false; invalidate(); };
  }, [connect, invalidate]);

  const refresh = useCallback(async () => {
    const id = familyIdRef.current;
    if (!id) return;
    const closed = closures.current;
    // Let a first load that is still running finish, so its result and its access checks are not discarded.
    await initialLoad.current?.catch(() => undefined);
    if (closed !== closures.current) return;
    const version = ++revision.current;
    try {
      const workspace = await loadWorkspace(id);
      if (version !== revision.current) return;
      setData(workspace); setError(null);
      saveCachedWorkspace(workspace);
    } catch (cause) {
      if (version === revision.current && cause instanceof ApiError && LOST_FAMILY_STATUSES.includes(cause.status)) {
        clearCachedWorkspace();
        setError(cause.message);
        setData(null);
      }
      throw cause;
    } finally {
      if (version === revision.current) { setLoading(false); setShowingSaved(false); }
    }
  }, []);

  function disconnect() {
    invalidate();
    familyIdRef.current = null;
    setData(null); setError(null); setLoading(false); setShowingSaved(false);
    clearCachedWorkspace();
    try { localStorage.removeItem(FAMILY_STORAGE_KEY); } catch { /* No server data is removed. */ }
  }

  if (loading && !data) return <main className="page"><p role="status" className="panel">가족 기록을 불러오고 있어요…</p></main>;
  if (!data) return <Onboarding error={error} connect={connect} />;
  const needsChild = !data.dashboard.children.length && ["/dashboard", "/records", "/insights", "/ai"].includes(path);
  return <Context.Provider value={{ ...data, refresh, disconnect }}>
    {process.env.NEXT_PUBLIC_NATIVE_AUTH_REDIRECT_URI && <QuickRecord key={data.family.id} familyId={data.family.id} babies={data.dashboard.children} refresh={refresh} />}
    {showingSaved && <p role="status" className="mx-auto max-w-2xl px-4 pt-3 text-sm text-ink-muted">저장된 기록을 먼저 보여드려요. 최신 기록을 확인하고 있어요…</p>}
    {error && <p role="alert" className="mx-auto max-w-2xl px-4 pt-3 text-sm text-accent-deep">{error}</p>}
    {needsChild ? <main className="page">
      <section className="panel space-y-4">
        <h1 className="text-2xl font-bold">아직 등록한 아이가 없어요</h1>
        <p className="text-ink-muted">아이 이름을 등록하면 수유와 수면 등 첫 기록을 남길 수 있어요. 생년월일은 나중에 입력해도 돼요.</p>
        <Link className="action primary flex w-full items-center justify-center" href="/settings#add-child">아이 추가</Link>
      </section>
    </main> : children}
  </Context.Provider>;
}

function Onboarding({ error, connect }: { error: string | null; connect: (id: string) => Promise<void> }) {
  const [name, setName] = useState("우리 가족");
  const [names, setNames] = useState<string[]>([]);
  const [birthDates, setBirthDates] = useState<string[]>([]);
  const [existingId, setExistingId] = useState("");
  const [invite, setInvite] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [localError, setLocalError] = useState<string | null>(null);
  async function submit(create: boolean) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setLocalError(null);
    try {
      const id = create ? (await setupFamily(name.trim(), names.map((value, index) => ({ name: value.trim(), birthOrder: index + 1, ...(birthDates[index] ? { birthDate: birthDates[index] } : {}) })))).family.id : existingId.trim();
      // Remember a successful setup before the subsequent read, so a failed read never requires creating it again.
      setExistingId(id);
      try { localStorage.setItem(FAMILY_STORAGE_KEY, id); } catch { /* ID stays visible for manual recovery. */ }
      await connect(id);
    } catch (cause) { setLocalError(cause instanceof Error ? cause.message : "등록에 실패했어요."); }
    finally { busyRef.current = false; setBusy(false); }
  }
  return <main className="page space-y-5">
    <header><p className="text-sm font-bold text-accent-deep">BabyLog</p><h1 className="mt-2 text-3xl font-bold">우리 가족의 첫 기록</h1><p className="mt-3 text-ink-muted">가족 이름만으로 시작할 수 있어요. 아이는 지금 추가하거나 나중에 설정에서 등록해 주세요.</p></header>
    {(localError || error) && <p role="alert" className="panel text-accent-deep">{localError || error}</p>}
    <form className="panel space-y-4" onSubmit={(event) => { event.preventDefault(); void submit(true); }}>
      <label className="block">가족 이름<input className="field mt-2" value={name} maxLength={100} required onChange={(e) => setName(e.target.value)} /></label>
      {names.map((value, index) => <div className="grid min-w-0 gap-3 sm:grid-cols-2" key={index}><label className="block min-w-0">{index + 1}번째 아이 이름<input className="field mt-2" value={value} required maxLength={100} onChange={(e) => setNames(names.map((name, i) => i === index ? e.target.value : name))} /></label><label className="native-date-shell block min-w-0 overflow-hidden">생년월일 <span className="text-ink-muted">(선택)</span><input aria-label={`${index + 1}번째 아이 생년월일`} type="date" max={new Date().toISOString().slice(0, 10)} className="field native-date-field mt-2 min-w-0 max-w-full" value={birthDates[index] ?? ""} onChange={(e) => setBirthDates(birthDates.map((date, i) => i === index ? e.target.value : date))} /></label></div>)}
      <div className="flex flex-wrap gap-2"><button className="action" type="button" disabled={names.length >= 8 || busy} onClick={() => { setNames([...names, ""]); setBirthDates([...birthDates, ""]); }}>아이 추가</button>{names.length > 0 && <button className="action" type="button" disabled={busy} onClick={() => { setNames(names.slice(0, -1)); setBirthDates(birthDates.slice(0, -1)); }}>마지막 아이 제외</button>}</div>
      <button className="action primary w-full" disabled={busy || !name.trim() || names.some((name) => !name.trim())}>{busy ? "연결 중…" : "가족 등록하고 시작"}</button>
    </form>
    {authHeaders().Authorization ? <form className="panel space-y-3" onSubmit={event => {
      event.preventDefault(); if (busyRef.current) return;
      busyRef.current = true; setBusy(true); setLocalError(null);
      void request<{ familyId: string }>("/invites/accept", { method: "POST", body: JSON.stringify({ token: invite.trim() }) })
        .then(result => connect(result.familyId)).catch(error => setLocalError(error.message))
        .finally(() => { busyRef.current = false; setBusy(false); });
    }}><label className="block">보호자 초대 코드<input className="field mt-2" required value={invite} onChange={e => setInvite(e.target.value)} /></label><button className="action w-full" disabled={busy}>초대 수락</button></form> : <form className="panel space-y-3" onSubmit={(event) => { event.preventDefault(); void submit(false); }}>
      <h2 className="font-bold">등록한 가족이 있나요?</h2><label className="block text-sm">가족 ID<input className="field mt-2" value={existingId} required pattern="[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}" onChange={(e) => setExistingId(e.target.value)} /></label>
      <button className="action w-full" disabled={busy}>기존 가족 연결</button>
    </form>}
  </main>;
}
