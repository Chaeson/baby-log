"use client";

import { useEffect, useState } from "react";
import { useWorkspace } from "@/components/workspace";
import { cameraRequest as request } from "./transport";
import { Camera } from "./camera";

type Created = { sessionId:string; code:string; viewerId?:string; expiresAtEpoch:number };
type ActiveCamera = { sessionId:string; deviceName:string; createdAt:string; viewerCount:number };

export default function CameraPage() {
  const { family } = useWorkspace();
  const [created,setCreated] = useState<Created|null>(null);
  const [cameras,setCameras] = useState<ActiveCamera[]>([]);
  const [loadingCameras,setLoadingCameras] = useState(true);
  const [joining,setJoining] = useState("");
  const [error,setError] = useState("");

  useEffect(()=>{
    if(created || joining) return;
    let active=true;
    async function loadCameras(silent=false){
      if(!silent&&active)setLoadingCameras(true);
      try{
        const result=await request<{cameras:ActiveCamera[]}>(`/families/${family.id}/cameras`);
        if(active)setCameras(result.cameras);
      }catch(cause){if(active&&!silent)setError(cause instanceof Error?cause.message:"가족 홈캠 목록을 불러오지 못했어요.");}
      finally{if(active&&!silent)setLoadingCameras(false);}
    }
    void loadCameras();
    const timer=setInterval(()=>void loadCameras(true),5000);
    return()=>{active=false;clearInterval(timer);};
  },[family.id,created,joining]);

  async function create(){
    setError("");setJoining("host");
    try{setCreated(await request<Created>(`/families/${family.id}/cameras`,{method:"POST",body:JSON.stringify({deviceName:"BabyLog 홈캠"})}));}
    catch(e){setError(e instanceof Error?e.message:"카메라 연결을 시작하지 못했어요.");}
    finally{setJoining("");}
  }
  async function join(sessionId:string){
    setError("");setJoining(sessionId);
    try{
      const result=await request<{sessionId:string;viewerId:string}>(`/families/${family.id}/cameras/join`,{method:"POST",body:JSON.stringify({sessionId})});
      setCreated({sessionId:result.sessionId,viewerId:result.viewerId,code:"",expiresAtEpoch:0});
    }catch(e){setError(e instanceof Error?e.message:"홈캠에 연결하지 못했어요. 목록을 새로고침하고 다시 선택해 주세요.");}
    finally{setJoining("");}
  }
  if(created)return <main className={`page ${created.viewerId?"camera-viewer-page":""}`}><Camera familyId={family.id} sessionId={created.sessionId} code={created.code} viewerId={created.viewerId} onEnd={()=>setCreated(null)}/></main>;
  return <main className="page space-y-5">
    <h1 className="text-3xl font-bold">가족 홈캠</h1>
    <section className="panel space-y-3"><h2 className="font-bold">이 기기를 카메라로 사용</h2><p className="text-sm">송출을 시작하면 같은 가족의 홈캠 목록에 표시됩니다. 화면을 켜 두고 충전기에 연결해 사용해 주세요.</p><button className="action primary w-full" disabled={!!joining} onClick={()=>void create()}>홈캠 송출 시작</button></section>
    <section className="space-y-3" aria-labelledby="camera-list-heading">
      <div className="flex items-center justify-between gap-3"><h2 id="camera-list-heading" className="text-xl font-bold">시청 가능한 홈캠</h2><button className="action" disabled={!!joining||loadingCameras} onClick={()=>{setLoadingCameras(true);void request<{cameras:ActiveCamera[]}>(`/families/${family.id}/cameras`).then(result=>setCameras(result.cameras)).catch(e=>setError(e instanceof Error?e.message:"목록을 새로고침하지 못했어요.")).finally(()=>setLoadingCameras(false));}}>새로고침</button></div>
      {loadingCameras&&cameras.length===0?<p className="panel" role="status">가족 홈캠을 찾고 있어요…</p>:cameras.length===0?<p className="panel text-sm">송출 중인 홈캠이 없습니다. 다른 기기에서 홈캠 송출을 시작하면 여기에 표시됩니다.</p>:<ul className="space-y-3">{cameras.map(camera=><li key={camera.sessionId}><button className="panel w-full text-left transition hover:border-accent focus-visible:outline-2 focus-visible:outline-accent" disabled={!!joining} onClick={()=>void join(camera.sessionId)}><span className="flex items-center justify-between gap-3"><span className="font-bold">{camera.deviceName}</span><span className="rounded-full bg-sage/20 px-3 py-1 text-sm">송출 중</span></span><span className="mt-2 block text-sm text-ink-muted">시작 {new Date(camera.createdAt).toLocaleTimeString("ko-KR",{hour:"2-digit",minute:"2-digit"})} · 시청 중 {camera.viewerCount}대</span><span className="mt-3 block text-sm font-bold">{joining===camera.sessionId?"연결 중…":"눌러서 시청"}</span></button></li>)}</ul>}
    </section>
    <p className="text-sm text-ink-muted">송출 기기와 시청 기기가 서로 다른 Wi-Fi나 모바일망을 사용해도 연결할 수 있어요. 네트워크 상태에 따라 연결이 제한될 수 있습니다. 영상은 저장되지 않습니다.</p>
    {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
  </main>;
}
