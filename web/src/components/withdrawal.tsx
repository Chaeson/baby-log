"use client";

import { useEffect, useState } from "react";
import { API_BASE_URL, FAMILY_STORAGE_KEY, request } from "@/lib/api";
import { clearSavedLogin, logout } from "@/lib/auth";

const receiptKey = "babylog:withdrawal-receipt";

export function Withdrawal() {
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function submit() {
    if (confirm !== "탈퇴" || busy) return;
    setBusy(true);
    try {
      const code = crypto.randomUUID();
      try { localStorage.setItem(receiptKey, code); } catch { /* Also shown after submission. */ }
      await request("/withdrawal", { method:"POST", body:JSON.stringify({confirm,receipt:code}) });
      try { localStorage.removeItem(FAMILY_STORAGE_KEY); } catch { /* Server blocks access. */ }
      clearSavedLogin();
      window.dispatchEvent(new CustomEvent("babylog-withdrawn", {detail:code}));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "접수 결과를 확인하지 못했어요.");
    } finally { setBusy(false); }
  }

  return <div className="space-y-3">
    <p>접수하면 즉시 계정 이용이 중지돼요. 계정과 개인 정보는 접수 후 7일 이내 삭제를 목표로 처리해요.</p>
    <p>마지막 보호자가 탈퇴하면 가족 기록도 삭제합니다. 다른 보호자가 있으면 공유 기록은 유지돼요. 대표 변경이나 외부 사본 확인이 필요하면 처리가 길어질 수 있어요.</p>
    <label className="block">계속하려면 ‘탈퇴’를 입력하세요.
      <input className="field mt-2" disabled={busy} value={confirm} onChange={e=>setConfirm(e.target.value)}/>
    </label>
    <button className="action w-full text-accent-deep" disabled={busy || confirm!=="탈퇴"} onClick={()=>void submit()}>
      {busy ? "접수 중…" : "탈퇴 및 삭제 요청"}
    </button>
    {message && <p role="alert">{message}</p>}
  </div>;
}

export function WithdrawalStatus() {
  const [receipt,setReceipt] = useState("");
  const [status,setStatus] = useState("");
  const [busy,setBusy] = useState(false);
  useEffect(()=>{
    try { setReceipt(localStorage.getItem(receiptKey) ?? ""); } catch { /* Allow manual lookup. */ }
  },[]);
  async function lookup() {
    setBusy(true);
    try {
      const res = await fetch(API_BASE_URL+"/api/v1/withdrawal/status", {
        method:"POST",headers:{"Content-Type":"application/json"},cache:"no-store",
        body:JSON.stringify({receipt:receipt.trim().toLowerCase()}),signal:AbortSignal.timeout(12000)
      });
      if (res.status===400 || res.status===404) {
        setStatus("접수번호를 확인해 주세요. 삭제 완료 후 30일이 지나면 조회할 수 없어요.");
        return;
      }
      if (!res.ok) throw Error();
      const result=await res.json();
      setStatus(result.status==="COMPLETED"
        ? new Date(result.completedAt).toLocaleDateString("ko-KR",{timeZone:"Asia/Seoul"})+" 계정 삭제가 완료됐어요."
        : "삭제 요청을 처리 중이에요. 접수 후 7일이 지났다면 only9984@gmail.com으로 문의해 주세요.");
    } catch { setStatus("조회할 수 없어요. 잠시 후 다시 시도해 주세요."); }
    finally { setBusy(false); }
  }
  return <details className="mt-2 text-left text-sm">
    <summary className="cursor-pointer py-3 text-center font-bold">탈퇴 및 삭제 결과 확인</summary>
    <label>접수번호<input className="field mt-1" autoComplete="off" maxLength={36} disabled={busy}
      value={receipt} onChange={e=>{setReceipt(e.target.value);setStatus("");}}/></label>
    <button className="action mt-2 w-full" disabled={busy || !receipt.trim()} onClick={()=>void lookup()}>삭제 결과 조회</button>
    <button className="action mt-2 w-full" disabled={busy} onClick={()=>{
      try { localStorage.removeItem(receiptKey); } catch { /* Storage unavailable. */ }
      setReceipt(""); setStatus("");
    }}>이 기기에서 접수번호 지우기</button>
    {status && <p className="mt-2" role="status">{status}</p>}
  </details>;
}

export function WithdrawalReceipt({receipt}:{receipt:string}) {
  return <div className="panel mx-auto mt-16 max-w-md space-y-3" role="status">
    <p>탈퇴를 접수했어요. 접수번호를 보관해 주세요. 로그인 화면에서 삭제 완료 후 30일까지 처리 결과를 확인할 수 있어요.</p>
    <code className="block select-all break-all">{receipt}</code>
    <button className="action w-full" onClick={logout}>로그아웃</button>
  </div>;

}
