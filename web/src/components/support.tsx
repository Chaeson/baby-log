"use client";

import { useRef, useState } from "react";
import { MessageSquarePlus } from "lucide-react";
import { FAMILY_STORAGE_KEY, request } from "@/lib/api";
import { Withdrawal } from "./withdrawal";

type Preferences = { version:number; owner:boolean; familyAi:boolean; ai:boolean; voice:boolean };
const failure = (e:unknown) => e instanceof Error ? e.message : "다시 시도해 주세요.";
const post = (data:unknown) => ({method:"POST", body:JSON.stringify(data)});

export function PolicyLink() {
  return <a className="block py-3 text-sm underline" href="/policy.html" target="_blank" rel="noopener">개인정보 처리방침 · 이용약관 (새 창)</a>;
}

export function Support({settings=false, familyId}:{settings?:boolean; familyId?:string}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode,setMode] = useState<"feedback"|"privacy"|"withdraw"|"done">("feedback");
  const [message,setMessage] = useState("");
  const [status,setStatus] = useState("");
  const [busy,setBusy] = useState(false);
  const [prefs,setPrefs] = useState<Preferences>();
  const [path,setPath] = useState("");
  const [hasFamily,setHasFamily] = useState(false);

  async function run(action:()=>Promise<void>) {
    if (busy) return;
    setBusy(true);
    setStatus("");
    try { await action(); } catch(e) { setStatus(failure(e)); } finally { setBusy(false); }
  }

  function open(privacy:boolean) {
    setMode(privacy?"privacy":"feedback");
    setStatus("");
    if (!dialog.current?.open) dialog.current?.showModal();
    if (!privacy) return;
    const id = familyId ?? localStorage.getItem(FAMILY_STORAGE_KEY);
    const endpoint = "/preferences"+(id?"/"+encodeURIComponent(id):"");
    setPath(endpoint);
    setHasFamily(!!id);
    setPrefs(undefined);
    void run(async()=>setPrefs(await request<Preferences>(endpoint)));
  }

  const titles = {feedback:"의견 보내기",privacy:"개인정보 및 계정",withdraw:"탈퇴 및 삭제 요청",done:"의견을 보냈어요"};
  return <>
    {settings ? <button className="action w-full" onClick={()=>open(true)}>AI · 음성 동의 및 계정 관리</button> :
      <aside aria-label="사용자 지원" className="fixed right-2 z-30" style={{bottom:"calc(5.5rem + env(safe-area-inset-bottom, 0px))"}}>
        <button aria-label="의견 보내기" aria-haspopup="dialog" className="primary flex min-h-14 min-w-12 flex-col items-center justify-center gap-1 rounded-2xl text-xs font-bold shadow-lg" onClick={()=>open(false)}>
          <MessageSquarePlus size={20} aria-hidden/>의견
        </button>
      </aside>}
    <dialog ref={dialog} aria-label={titles[mode]} onCancel={e=>{if(busy)e.preventDefault()}}
      className="panel fixed inset-0 m-auto max-h-[85dvh] w-[min(92vw,26rem)] overflow-y-auto text-ink backdrop:bg-black/45">
      <div className="space-y-4">
        <header className="flex items-center justify-between gap-2"><h2 className="text-xl font-bold">{titles[mode]}</h2>
          <button className="action" disabled={busy} onClick={()=>dialog.current?.close()}>닫기</button></header>
        {mode==="feedback" && <form className="space-y-3" onSubmit={e=>{e.preventDefault(); void run(async()=>{
          await request("/feedback",post({message:message.trim()}));
          setMessage(""); setMode("done");
        });}}>
          <label className="block">어떤 점을 개선하면 좋을까요?
            <textarea className="field mt-2 py-3" rows={5} maxLength={1500} required placeholder="불편했던 화면이나 원하는 기능을 알려주세요." value={message} onChange={e=>setMessage(e.target.value)} disabled={busy}/>
          </label>
          <p className="text-sm">아이 이름, 건강 정보, 연락처는 적지 마세요. 운영자가 개선을 위해 의견과 계정 식별자를 확인하며 90일 뒤 자동 삭제 대상이 됩니다.</p>
          <button className="action primary w-full" disabled={busy||!message.trim()}>의견 보내기</button>
          <button type="button" className="action w-full" disabled={busy} onClick={()=>open(true)}>개인정보 및 계정 관리</button>
        </form>}
        {mode==="done" && <p>감사합니다. 운영자가 확인하고 개선에 참고할게요.</p>}
        {mode==="privacy" && <>
          <p className="text-sm">모두 선택 사항입니다. 동의하지 않아도 직접 기록할 수 있어요. 선택을 해제하고 저장하면 이후 전송이 중단됩니다. 이미 전송된 사본과 변경 이력은 별도 삭제가 필요합니다.</p>
          {prefs && <fieldset disabled={busy} className="space-y-3">
            {(["familyAi","ai","voice"] as const).map(key=>key==="familyAi"&&!hasFamily?null:
              <label key={key} className="flex min-h-12 items-start gap-3 text-sm leading-6">
                <input type="checkbox" className="mt-1 size-5 shrink-0" checked={!!prefs[key]} disabled={key==="familyAi"&&!prefs.owner} onChange={e=>setPrefs({...prefs,[key]:e.target.checked})}/>
                {key==="familyAi"?"가족 AI 허용 · 보호 권한을 확인했으며, 동의한 보호자가 아이별 기록을 OpenAI에 전송해 질문하도록 허용합니다. 가족 대표만 변경할 수 있어요."
                  :key==="ai"?"개인 AI 동의 · 질문, 최근 대화, 관련 아이 정보와 최대 30일의 육아·건강 기록을 OpenAI에 보내고 보호자별 최근 대화를 최대 7일간 기억합니다.":"음성 인식 시 녹음을 OpenAI에 전송하는 데 동의합니다."}
              </label>)}
            <button className="action primary w-full" onClick={()=>void run(async()=>{
              const {version,ai,voice,familyAi,owner}=prefs;
              setPrefs(await request<Preferences>(path,post({version,ai,aiVersion:2,voice,...(owner?{familyAi}:{})})));
              setStatus("선택을 저장했어요.");
            })}>동의 설정 저장</button>
          </fieldset>}
          <button className="action" disabled={busy} onClick={()=>{setStatus("");setMode("withdraw")}}>탈퇴 및 삭제 요청</button>
        </>}
        {mode==="withdraw" && <Withdrawal />}
        <p role="status">{busy?"처리 중…":status}</p>
        <PolicyLink/>
      </div>
    </dialog>
  </>;
}
