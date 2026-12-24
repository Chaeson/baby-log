"use client";

import { useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/workspace";
import { askLiveAi, loadAiTurns, type AiTurn, type LiveAiAnswer } from "@/lib/api";

type Message = AiTurn & Partial<LiveAiAnswer> & { restored?: boolean };

export function AiPage() {
  const { family } = useWorkspace();
  return <FamilyAi key={family.id} />;
}

function FamilyAi() {
  const { family, dashboard } = useWorkspace();
  const [target, setTarget] = useState("family");
  const [visited, setVisited] = useState(["family"]);
  const tabs = [
    ...dashboard.children.map(child => ({ id: child.childId, name: child.name })),
    { id: "family", name: "가족" },
  ];
  const current = tabs.some(tab => tab.id === target) ? target : "family";

  return <main className="page flex h-dvh flex-col gap-3 !pb-[calc(4.5rem+max(1rem,env(safe-area-inset-bottom)))]">
    <h1 className="text-2xl font-bold">AI 도우미</h1>
    <div className="flex shrink-0 gap-2 overflow-x-auto pb-1" aria-label="AI 대상 선택">
      {tabs.map(({id, name}) => <button key={id} aria-pressed={current === id}
        className={`action shrink-0 ${current === id ? "primary" : ""}`}
        onClick={() => {
          setTarget(id);
          setVisited(ids => ids.includes(id) ? ids : [...ids, id]);
        }}>{name} AI</button>)}
    </div>
    {tabs.filter(tab => visited.includes(tab.id)).map(({id, name}) =>
      <Conversation key={id} familyId={family.id} childId={id === "family" ? null : id}
        name={name} active={current === id} />)}
  </main>;
}

function Conversation({ familyId, childId, name, active }: {
  familyId: string; childId: string | null; name: string; active: boolean;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState("");
  const [loading, setLoading] = useState(true);
  const [historyError, setHistoryError] = useState(false);
  const [error, setError] = useState("");
  const log = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    loadAiTurns(familyId, childId, signal).then(({ turns }) => {
      if (!signal.aborted) setMessages(turns.map(turn => ({ ...turn, restored: true })));
    }).catch(() => {
      if (!signal.aborted) setHistoryError(true);
    }).finally(() => {
      if (!signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [familyId, childId]);

  useEffect(() => {
    const container = log.current;
    if (!active || !container) return;
    const latest = container.lastElementChild;
    container.scrollTop = latest instanceof HTMLElement
      ? Math.min(container.scrollHeight, latest.offsetTop) : 0;
  }, [active, messages, pending, error]);

  async function ask() {
    const text = question.trim();
    if (!text || pending || loading) return;
    setError("");
    setPending(text);
    setQuestion("");
    try {
      const result = await askLiveAi(familyId, {
        scope: childId ? "CHILD" : "FAMILY", ...(childId ? {childId} : {}), question: text,
      });
      setMessages(items => [...items, { at: Date.now(), question: text, ...result }]);
    } catch (cause) {
      setQuestion(text);
      setError(cause instanceof Error ? cause.message : "AI 답변을 불러오지 못했어요.");
    } finally {
      setPending("");
    }
  }

  return <section aria-label={name + " AI 대화"} className={active ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
    <div ref={log} role="log" aria-label="대화 내용" className="relative min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain py-3 [overflow-wrap:anywhere]">
      {loading && <p className="text-center text-sm text-ink-muted">최근 대화를 불러오고 있어요…</p>}
      {historyError && <p className="text-sm text-accent-deep">이전 대화를 불러오지 못했어요. 새 질문은 보낼 수 있어요.</p>}
      {!loading && !messages.length && !pending && <div className="panel space-y-3">
        <h2 className="text-lg font-bold">{name} 기록에서 무엇이 궁금하세요?</h2>
        <p className="text-sm leading-6 text-ink-muted">방금 저장한 기록부터 최대 30일간의 변화를 살펴볼 수 있어요.</p>
        {[childId ? "마지막 분유 언제야?" : "오늘 누가 더 많이 먹었어?", "최근 7일 수면 패턴은 어때?"].map(text =>
          <button key={text} className="action w-full" onClick={() => setQuestion(text)}>{text}</button>)}
      </div>}
      {messages.some(m => m.restored) && <p className="text-center text-xs text-ink-muted">최근 7일 중 마지막 세 문답까지 불러와요. 긴 문답은 앞부분만 표시돼요.</p>}
      {messages.map((message, index) => <article key={message.at + "-" + index} className="space-y-2">
        <Question text={message.question} />
        <div className="flex items-center gap-2 text-xs text-ink-muted">
          <strong className="text-sm text-sage-deep">{name} AI</strong>
          <time dateTime={new Date(message.at).toISOString()}>{new Date(message.at).toLocaleString("ko-KR", {
            month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit", timeZone:"Asia/Seoul"
          })}</time>
          {message.mode === "local" && <span>기록에서 바로 확인</span>}
        </div>
        <div className="w-fit max-w-[94%] space-y-2 rounded-3xl rounded-tl-md border border-line bg-surface px-4 py-3">
          <p role={index === messages.length - 1 ? "status" : undefined} className="whitespace-pre-wrap leading-7">{message.answer}</p>
          {!!message.sources?.length && <p className="text-xs leading-5 text-ink-muted">참고 기록: {message.sources.join(", ")}</p>}
        </div>
      </article>)}
      {pending && <div className="space-y-3"><Question text={pending} /><p className="text-sm text-ink-muted">{name} AI가 기록을 확인하고 있어요…</p></div>}
      {error && <p role="alert" className="text-sm text-accent-deep">{error}</p>}
    </div>
    <form className="shrink-0 border-t border-line py-2 pr-12" onSubmit={event => { event.preventDefault(); void ask(); }}>
      <div className="flex items-end gap-2">
        <textarea aria-label="AI 질문" rows={2} maxLength={1200} disabled={!!pending}
          className="field resize-none py-2" value={question} placeholder={messages.length ? "이어서 질문해 보세요" : "질문을 입력하세요"}
          onChange={event => setQuestion(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing && (event.metaKey || event.ctrlKey)) {
              event.preventDefault(); void ask();
            }
          }} />
        <button aria-label="질문하기" className="action primary shrink-0" disabled={loading || !!pending || !question.trim()}>전송</button>
      </div>
      <p className="mt-2 text-xs text-ink-muted">기록을 바탕으로 한 참고 정보이며 의료 진단은 아니에요.</p>
    </form>
  </section>;
}

function Question({ text }: { text: string }) {
  return <p className="ml-auto w-fit max-w-[88%] whitespace-pre-wrap rounded-3xl rounded-tr-md bg-ink px-4 py-3 leading-6 text-surface">
    <span className="sr-only">내 질문 </span>{text}
  </p>;
}
