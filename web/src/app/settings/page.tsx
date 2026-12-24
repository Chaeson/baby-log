"use client";

import { useEffect, useState } from "react";
import { useWorkspace } from "@/components/workspace";
import { Withdrawal } from "@/components/withdrawal";
import { loadChildren, request, updateChildBirthDate, type Child } from "@/lib/api";
import { authHeaders, logout } from "@/lib/auth";
import { Support } from "@/components/support";
import { FormulaSettings } from "./formula-settings";
import { NotificationSettingsPanel } from "./notification-settings";

export default function SettingsPage() {
  const { family, dashboard, formulaInventory, refresh } = useWorkspace();
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(() => typeof window !== "undefined" && window.location.hash === "#add-child");
  const [childrenLoaded, setChildrenLoaded] = useState(false);
  const [birthDate, setBirthDate] = useState("");
  const [children, setChildren] = useState<Child[]>([]);
  const order = [1, 2, 3, 4, 5, 6, 7, 8].find(n => !children.some(child => child.birthOrder === n));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [invite, setInvite] = useState("");
  const [showWithdrawal, setShowWithdrawal] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void loadChildren(family.id, controller.signal).then(
      items => {
        if (controller.signal.aborted) return;
        setChildren(items);
        setChildrenLoaded(true);
      },
      () => { if (!controller.signal.aborted) setMessage("아이 정보를 불러오지 못했어요."); },
    );
    return () => controller.abort();
  }, [family.id, dashboard.children.length]);
  function closeForm() {
    setName("");
    setBirthDate("");
    setAdding(false);
    if (window.location.hash === "#add-child") {
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    }
  }
  async function addChild() {
    if (busy || !childrenLoaded || !order || !name.trim()) return;
    setBusy(true); setMessage(null);
    let saved = false;
    try {
      const added = await request<Child>(`/families/${family.id}/children`, { method: "POST", body: JSON.stringify({ name: name.trim(), birthOrder: order, ...(birthDate ? { birthDate } : {}) }) });
      saved = true;
      setChildren(items => [...items, added].sort((a, b) => a.birthOrder - b.birthOrder));
      closeForm();
      await refresh(); setMessage("아이를 등록했어요.");
    } catch (cause) { setMessage(saved ? "아이 등록은 완료됐어요. 새로고침해 주세요." : cause instanceof Error ? cause.message : "등록에 실패했어요."); }
    finally { setBusy(false); }
  }
  async function saveBirthDate(childId: string, value: string) {
    if (busy) return;
    setBusy(true); setMessage(null);
    try {
      const updated = await updateChildBirthDate(family.id, childId, value || null);
      setChildren((items) => items.map((child) => child.id === updated.id ? updated : child));
      setMessage("생년월일을 저장했어요.");
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : "생년월일을 저장하지 못했어요."); }
    finally { setBusy(false); }
  }
  return <main className="page space-y-5">
    <h1 className="text-3xl font-bold">설정</h1>
    <section className="panel space-y-3">
      <h2 className="text-lg font-bold">우리 아이</h2>
      <ul className="space-y-3">{children.map((c) => <li key={c.id} className="rounded-xl bg-canvas p-3"><p className="font-bold">{c.name}{c.nickname ? ` · ${c.nickname}` : ""}</p><label className="native-date-shell mt-2 block min-w-0 overflow-hidden text-sm font-semibold">생년월일<input aria-label={`${c.name} 생년월일`} type="date" max={new Date().toISOString().slice(0, 10)} defaultValue={c.birthDate ?? ""} disabled={busy} className="field native-date-field mt-1 min-w-0 max-w-full" onBlur={(event) => { if (event.currentTarget.value !== (c.birthDate ?? "")) void saveBirthDate(c.id, event.currentTarget.value); }} /></label></li>)}</ul>
      {childrenLoaded && !children.length && <p className="text-sm text-ink-muted">아직 등록한 아이가 없어요.</p>}
      <div id="add-child" className="scroll-mt-6">
        {childrenLoaded && order && (!adding ? (
          <button type="button" className="action w-full" disabled={busy}
            onClick={() => { setMessage(null); setAdding(true); }}><span aria-hidden="true">＋ </span>아이 추가</button>
        ) : (
          <form className="space-y-3 rounded-xl bg-canvas p-3" onSubmit={event => { event.preventDefault(); void addChild(); }}>
            <h3 className="font-bold">아이 추가</h3>
            <label className="block">이름
              <input className="field mt-2" required maxLength={100} disabled={busy} value={name} onChange={e => setName(e.target.value)} />
            </label>
            <label className="native-date-shell block min-w-0 overflow-hidden">생년월일 <span className="text-ink-muted">(선택)</span>
              <input type="date" max={new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" })}
                className="field native-date-field mt-2 min-w-0 max-w-full" disabled={busy} value={birthDate} onChange={e => setBirthDate(e.target.value)} />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" className="action" disabled={busy} onClick={() => { setMessage(null); closeForm(); }}>취소</button>
              <button className="action primary" disabled={busy || !name.trim()}>아이 등록</button>
            </div>
          </form>
        ))}
      </div>
      {message && <p role="status" className="text-sm">{message}</p>}
    </section>
    <Support settings familyId={family.id}/>
    {authHeaders().Authorization && <section className="panel space-y-3"><h2 className="font-bold">보호자 초대</h2><p className="text-sm">가족 소유자가 만든 코드는 24시간 동안 한 번 사용할 수 있어요. 초대받은 보호자는 로그인 후 코드를 입력하세요.</p><button className="action" disabled={busy} onClick={() => {
      setBusy(true);
      void request<{ token: string }>(`/families/${family.id}/invites`, { method: "POST" }).then(result => setInvite(result.token)).catch(error => setMessage(error.message)).finally(() => setBusy(false));
    }}>초대 코드 만들기</button>{invite && <code className="block break-all select-all">{invite}</code>}<button className="action" onClick={logout}>로그아웃</button></section>}
    <section className="panel space-y-3"><h2 className="text-lg font-bold">{family.name}</h2>
      <p className="text-sm text-ink-muted">가족 ID</p><code className="block break-all text-sm select-all">{family.id}</code>
      <p className="text-sm text-ink-muted">이 브라우저는 가족 연결만 기억해요. 육아 기록은 서버에서 불러옵니다.</p>
    </section>
    <FormulaSettings familyId={family.id} inventory={formulaInventory} onChanged={refresh} />
    <NotificationSettingsPanel familyId={family.id} children={children} />
    <section className="panel space-y-3"><h2 className="font-bold">회원 탈퇴 및 가족 연결 해제</h2>
      <p className="text-sm">가족 연결을 해제하면 BabyLog 회원 탈퇴를 함께 요청하게 됩니다.</p>
      <button className="action" aria-expanded={showWithdrawal} onClick={()=>setShowWithdrawal(!showWithdrawal)}>{showWithdrawal ? "닫기" : "탈퇴 절차 시작"}</button>
      {showWithdrawal && <Withdrawal />}
    </section>
  </main>;
}
