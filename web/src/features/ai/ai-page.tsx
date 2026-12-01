"use client";

import { useState } from "react";
import { useWorkspace } from "@/components/workspace";
import { askArchivedAi, type ArchivedAiAnswer } from "@/lib/api";

export function AiPage() {
  const { family, dashboard } = useWorkspace();
  const [childId, setChildId] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<ArchivedAiAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function ask() {
    if (!question.trim() || busy) return;
    setBusy(true); setError(null); setAnswer(null);
    try {
      setAnswer(await askArchivedAi(family.id, { scope: childId ? "CHILD" : "FAMILY", ...(childId ? { childId } : {}), question: question.trim() }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "AI 답변을 불러오지 못했어요.");
    } finally { setBusy(false); }
  }

  const activeName = childId ? dashboard.children.find((child) => child.childId === childId)?.name : "쌍둥이";
  return <main className="page space-y-5"><header><h1 className="text-3xl font-bold">AI 도우미</h1><p className="mt-2 text-ink-muted">매일 저장된 기록을 바탕으로 답해요. 오늘 기록은 다음 자정 아카이브 후 참고할 수 있어요.</p></header>
    <div className="flex flex-wrap gap-2" aria-label="AI 대상 선택">{dashboard.children.map((child) => <button key={child.childId} className={`action ${childId === child.childId ? "primary" : ""}`} aria-pressed={childId === child.childId} onClick={() => { setChildId(child.childId); setAnswer(null); }}>{child.name} AI</button>)}<button className={`action ${childId === null ? "primary" : ""}`} aria-pressed={childId === null} onClick={() => { setChildId(null); setAnswer(null); }}>쌍둥이 AI</button></div>
    <section className="panel space-y-3"><h2 className="text-lg font-bold">{activeName}에게 물어보기</h2><label className="block text-sm font-bold">AI 질문<textarea aria-label="AI 질문" className="field mt-2 min-h-28" value={question} maxLength={1200} placeholder="예: 최근 기록에서 누가 더 많이 먹었어?" onChange={(event) => setQuestion(event.target.value)} /></label><button className="action primary w-full" disabled={busy || !question.trim()} onClick={() => void ask()}>{busy ? "기록을 확인하는 중…" : "질문하기"}</button></section>
    {error && <p role="alert" className="panel text-accent-deep">{error}</p>}
    {answer && <section className="panel space-y-3" aria-live="polite"><h2 className="text-lg font-bold">답변</h2><p role="status" className="whitespace-pre-wrap leading-7">{answer.answer}</p><p className="text-sm text-ink-muted">참고 기록: {answer.sources.join(", ")}</p><p className="text-xs text-ink-muted">기록 기반 참고 정보이며 의료 진단은 아니에요.</p></section>}
  </main>;
}
