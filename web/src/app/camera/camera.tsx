"use client";

import { useEffect, useRef, useState } from "react";
import { cameraRequest as request, candidateQueue } from "./transport";

type Signal={sequence:string;cursor:string;viewerId:string;signalType:string;payload:unknown};
type CameraProps={familyId:string;sessionId:string;code:string;viewerId?:string;onEnd:()=>void};

function newParticipantId(){const bytes=new Uint8Array(16);crypto.getRandomValues(bytes);return Array.from(bytes,value=>value.toString(16).padStart(2,"0")).join("");}

export function Camera(props:CameraProps){if(props.code)return <CameraHost {...props}/>;if(props.viewerId)return <CameraViewer {...props} viewerId={props.viewerId}/>;return <p role="alert">시청 연결 정보를 확인할 수 없어요. 홈캠 목록에서 다시 선택해 주세요.</p>;}

function CameraHost({familyId,sessionId,onEnd}:CameraProps){
  const video=useRef<HTMLVideoElement>(null);
  const stream=useRef<MediaStream|null>(null);
  const participant=useRef(newParticipantId());
  const peers=useRef(new Map<string,RTCPeerConnection>());
  const pending=useRef(new Map<string,RTCIceCandidateInit[]>());
  const [status,setStatus]=useState("카메라 권한을 확인하고 있어요");
  const [viewers,setViewers]=useState(0);
  const [error,setError]=useState("");

  useEffect(()=>{
    const enqueue=candidateQueue();
    let stopped=false;
    let cursor="";
    let iceServers:RTCIceServer[]=[];
    async function send(viewerId:string,signalType:"offer"|"answer"|"candidate",payload:unknown){await request(`/families/${familyId}/cameras/${sessionId}`,{method:"POST",body:JSON.stringify({side:"CAMERA",viewerId,participantId:participant.current,signalType,payload})});}
    function peerFor(viewerId:string){
      let pc=peers.current.get(viewerId);if(pc)return pc;
      pc=new RTCPeerConnection({iceServers});peers.current.set(viewerId,pc);
      stream.current?.getTracks().forEach(track=>pc!.addTrack(track,stream.current!));
      pc.onicecandidate=event=>{if(event.candidate)void enqueue(async()=>{if(!stopped && peers.current.get(viewerId)===pc)await send(viewerId,"candidate",event.candidate!.toJSON());}).catch(()=>{if(!stopped)setError("연결 신호를 보내지 못했어요. 인터넷 연결을 확인해 주세요.");});};
      pc.oniceconnectionstatechange=()=>{if(!stopped&&pc!.iceConnectionState==="failed")setError("영상 연결에 실패했어요. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.");};
      return pc;
    }
    async function start(){
      if(!navigator.mediaDevices?.getUserMedia)throw new Error("이 브라우저는 카메라 사용을 지원하지 않아요. 최신 브라우저를 사용해 주세요.");
      const ice=await request<{iceServers:RTCIceServer[]}>(`/families/${familyId}/cameras/${sessionId}/ice-config`);
      iceServers=ice.iceServers;
      if(stopped)return;
      let media:MediaStream;
      try{media=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:"environment"},width:{ideal:1280},height:{ideal:720},aspectRatio:{ideal:16/9}},audio:true});}
      catch{try{media=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:"environment"},width:{ideal:1280},height:{ideal:720},aspectRatio:{ideal:16/9}},audio:false});setStatus("가로 영상으로 연결했어요. 소리는 꺼져 있습니다.");}catch{throw new Error("카메라 권한을 허용해 주세요. 휴대폰을 가로로 돌려 촬영해 주세요.");}}
      if(stopped){media.getTracks().forEach(track=>track.stop());return;}
      stream.current=media;if(video.current){video.current.srcObject=media;void video.current.play().catch(()=>{});}
      try{const orientation=screen.orientation as ScreenOrientation&{lock?:(orientation:"landscape")=>Promise<void>};await orientation.lock?.("landscape");}catch{/* iOS Safari may not support orientation locking. */}
      while(!stopped){
        const result=await request<{status:string;viewers:string[];messages:Signal[]}>(`/families/${familyId}/cameras/${sessionId}?side=CAMERA&participantId=${participant.current}&after=${encodeURIComponent(cursor)}`);
        if(result.status==="ENDED"){setStatus("카메라가 종료됐어요.");break;}
        setViewers(result.viewers.length);
        const active=new Set(result.viewers);
        for(const [id,pc] of peers.current){if(!active.has(id)){pc.close();peers.current.delete(id);pending.current.delete(id);}}
        for(const signal of result.messages){
          cursor=signal.cursor;
          const pc=peerFor(signal.viewerId);
          if(signal.signalType==="offer"){
            await pc.setRemoteDescription(signal.payload as RTCSessionDescriptionInit);
            const queued=pending.current.get(signal.viewerId)??[];for(const candidate of queued)await pc.addIceCandidate(candidate);pending.current.delete(signal.viewerId);
            const answer=await pc.createAnswer();await pc.setLocalDescription(answer);await send(signal.viewerId,"answer",pc.localDescription);
          }else if(signal.signalType==="candidate"){
            const candidate=signal.payload as RTCIceCandidateInit;
            if(pc.remoteDescription)await pc.addIceCandidate(candidate);
            else pending.current.set(signal.viewerId,[...(pending.current.get(signal.viewerId)??[]),candidate]);
          }
        }
        setStatus(result.viewers.length?`가족 기기 ${result.viewers.length}대에 송출 중이에요`:`가족 홈캠 선택 목록에 표시 중이에요`);
        await new Promise(resolve=>setTimeout(resolve,1000));
      }
    }
    void start().catch(e=>{if(!stopped){setError(e instanceof Error?e.message:"카메라 연결을 시작하지 못했어요.");setStatus("연결할 수 없어요");}});
    return()=>{stopped=true;stream.current?.getTracks().forEach(track=>track.stop());for(const pc of peers.current.values())pc.close();peers.current.clear();};
  },[familyId,sessionId]);

  async function end(){try{await request(`/families/${familyId}/cameras/${sessionId}`,{method:"DELETE"});}catch{}stream.current?.getTracks().forEach(track=>track.stop());onEnd();}
  return <section className="space-y-4"><h1 className="text-2xl font-bold">가족 홈캠 송출 중</h1><p role="status">{status}</p>{error&&<p role="alert">{error}</p>}<video ref={video} autoPlay playsInline muted className="aspect-video w-full rounded-2xl bg-black object-cover"/><p className="text-sm">가족의 홈캠 선택 목록에 표시됩니다. 휴대폰을 가로로 놓고 화면을 켜 둔 채 충전기에 연결해 주세요.</p><button className="action w-full" onClick={()=>void end()}>홈캠 종료</button></section>;
}

function CameraViewer({familyId,sessionId,viewerId,onEnd}:{familyId:string;sessionId:string;viewerId:string;code:string;onEnd:()=>void}){
  const video=useRef<HTMLVideoElement>(null);
  const peer=useRef<RTCPeerConnection|null>(null);
  const remoteStream=useRef<MediaStream|null>(null);
  const participant=useRef(newParticipantId());
  const [status,setStatus]=useState("영상 연결을 기다리고 있어요");
  const [error,setError]=useState("");
  const [orientationMessage,setOrientationMessage]=useState("");
  const [muted,setMuted]=useState(true);
  const [playbackBlocked,setPlaybackBlocked]=useState(false);
  const [isLandscape,setIsLandscape]=useState(false);
  const [isFullscreen,setIsFullscreen]=useState(false);
  function playRemote(){
    if(!video.current)return;
    const playback=video.current.play();
    if(playback&&typeof playback.catch==="function")void playback.then(()=>setPlaybackBlocked(false)).catch(()=>setPlaybackBlocked(true));
  }
  useEffect(()=>{
    const enqueue=candidateQueue();
    let stopped=false;let cursor="";const pending:RTCIceCandidateInit[]=[];
    let pc:RTCPeerConnection|null=null;
    remoteStream.current=new MediaStream();
    function handleTrack(event:RTCTrackEvent){
      if(!video.current||!remoteStream.current)return;
      const streamTracks=event.streams&&event.streams.length?event.streams[0].getTracks():[event.track];
      streamTracks.forEach(track=>{if(!remoteStream.current!.getTracks().some(existing=>existing.id===track.id))remoteStream.current!.addTrack(track);});
      video.current.srcObject=remoteStream.current;
      event.track.onunmute=()=>playRemote();
      setStatus("영상 신호를 받았어요. 화면을 준비하고 있어요");
      playRemote();
    }
    async function send(signalType:"offer"|"answer"|"candidate",payload:unknown){await request(`/families/${familyId}/cameras/${sessionId}`,{method:"POST",body:JSON.stringify({side:"VIEWER",viewerId,participantId:participant.current,signalType,payload})});}
    async function start(){
      const ice=await request<{iceServers:RTCIceServer[]}>(`/families/${familyId}/cameras/${sessionId}/ice-config`);
      if(stopped)return;
      const connection=new RTCPeerConnection({iceServers:ice.iceServers});pc=connection;peer.current=connection;
      connection.ontrack=handleTrack;
      connection.oniceconnectionstatechange=()=>{if(stopped)return;if(connection.iceConnectionState==="connected"||connection.iceConnectionState==="completed")setStatus("영상이 연결됐어요");else if(connection.iceConnectionState==="checking")setStatus("영상 연결을 확인하고 있어요");else if(connection.iceConnectionState==="disconnected")setStatus("연결이 잠시 끊겼어요. 다시 연결을 시도하고 있어요.");else if(connection.iceConnectionState==="failed")setError("영상 연결에 실패했어요. 인터넷 연결을 확인한 뒤 다시 연결해 주세요.");};
      connection.onicecandidate=event=>{if(event.candidate)void enqueue(async()=>{if(!stopped)await send("candidate",event.candidate!.toJSON());}).catch(()=>{if(!stopped)setError("연결 신호를 보내지 못했어요.");});};
      let offer:RTCSessionDescriptionInit;
      if(typeof connection.addTransceiver==="function"){
        connection.addTransceiver("video",{direction:"recvonly"});
        connection.addTransceiver("audio",{direction:"recvonly"});
        offer=await connection.createOffer();
      }else offer=await connection.createOffer({offerToReceiveAudio:true,offerToReceiveVideo:true});
      await connection.setLocalDescription(offer);await send("offer",connection.localDescription);
      while(!stopped){const result=await request<{status:string;messages:Signal[]}>(`/families/${familyId}/cameras/${sessionId}?side=VIEWER&viewerId=${viewerId}&participantId=${participant.current}&after=${encodeURIComponent(cursor)}`);if(result.status==="ENDED"){setStatus("홈캠이 종료됐어요.");break;}for(const signal of result.messages){cursor=signal.cursor;if(signal.signalType==="answer"){await connection.setRemoteDescription(signal.payload as RTCSessionDescriptionInit);while(pending.length)await connection.addIceCandidate(pending.shift()!);setStatus("영상 신호를 연결하고 있어요");}else if(signal.signalType==="candidate"){const candidate=signal.payload as RTCIceCandidateInit;if(connection.remoteDescription)await connection.addIceCandidate(candidate);else pending.push(candidate);}}await new Promise(resolve=>setTimeout(resolve,connection.iceConnectionState==="connected"||connection.iceConnectionState==="completed"?3000:1000));}
    }
    void start().catch(e=>{if(!stopped){setError(e instanceof Error?e.message:"영상 연결에 실패했어요.");setStatus("연결할 수 없어요");}});
    return()=>{stopped=true;pc?.close();};
  },[familyId,sessionId,viewerId]);
  useEffect(()=>{
    const update=()=>{const landscape=window.matchMedia("(orientation: landscape)").matches;setIsLandscape(landscape);if(landscape)setOrientationMessage("");};
    const updateFullscreen=()=>setIsFullscreen(!!document.fullscreenElement);
    update();window.addEventListener("orientationchange",update);window.addEventListener("resize",update);
    document.addEventListener("fullscreenchange",updateFullscreen);
    return()=>{window.removeEventListener("orientationchange",update);window.removeEventListener("resize",update);document.removeEventListener("fullscreenchange",updateFullscreen);};
  },[]);
  async function end(){try{await request(`/families/${familyId}/cameras/${sessionId}?side=VIEWER&viewerId=${viewerId}`,{method:"DELETE"});}catch{}onEnd();}
  async function openLandscape(){
    try{
      const container=document.getElementById("camera-viewer-screen");
      if(document.fullscreenElement){await document.exitFullscreen?.();try{screen.orientation?.unlock?.();}catch{}return;}
      if(container?.requestFullscreen)await container.requestFullscreen();
      const orientation=screen.orientation as ScreenOrientation&{lock?:(orientation:"landscape")=>Promise<void>};
      if(orientation?.lock)await orientation.lock("landscape");
      else setOrientationMessage("이 브라우저는 자동 회전을 지원하지 않아요. 휴대폰을 가로로 돌려 주세요.");
    }catch{
      setOrientationMessage("자동 회전이 지원되지 않으면 휴대폰을 가로로 돌려 주세요.");
    }
  }
  return <section id="camera-viewer-screen" className="camera-viewer"><h1 className="text-2xl font-bold">가족 홈캠</h1><p role="status">{status}</p>{error&&<p role="alert">{error}</p>}{orientationMessage&&<p role="status" className="camera-orientation-hint">{orientationMessage}</p>}{!isLandscape&&!orientationMessage&&<p className="camera-orientation-hint">가로로 돌리면 영상이 더 크게 보여요.</p>}{playbackBlocked&&<button className="action" onClick={()=>playRemote()}>영상 재생</button>}<video ref={video} autoPlay playsInline muted={muted} controls onLoadedMetadata={playRemote} className="camera-viewer-video rounded-2xl bg-black object-contain"/><div className="camera-viewer-actions"><button className="action" onClick={()=>void openLandscape()}>{isFullscreen?"전체 화면 종료":"가로 전체 화면"}</button><button className="action" onClick={()=>{setMuted(value=>!value);playRemote();}}>{muted?"소리 켜기":"소리 끄기"}</button><button className="action" onClick={()=>void end()}>이 기기 연결 종료</button></div></section>;
}
