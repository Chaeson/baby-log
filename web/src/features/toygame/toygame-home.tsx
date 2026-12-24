"use client";

import { useEffect, useState } from "react";
import { logout } from "@/lib/auth";

type GameId = "NO.001" | "NO.002";

const games: Array<{ id: GameId; title: string; description: string; accent: string }> = [
  { id: "NO.001", title: "빠른 손", description: "화면을 보고 빠르게 탭하세요.", accent: "bg-accent" },
  { id: "NO.002", title: "15초 챌린지", description: "짧은 이동 시간에 탭을 최대한 많이 모아요.", accent: "bg-sage" },
];

export function ToyGameHome() {
  const [selected, setSelected] = useState<GameId | null>(null);
  const [score, setScore] = useState(0);
  const [seconds, setSeconds] = useState(15);

  useEffect(() => {
    if (selected !== "NO.002" || seconds <= 0) return;
    const timer = window.setInterval(() => setSeconds(value => Math.max(0, value - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [selected, seconds]);

  function start(id: GameId) {
    setSelected(id);
    setScore(0);
    setSeconds(15);
  }

  if (selected) {
    const finished = selected === "NO.002" && seconds === 0;
    return <main className="page space-y-5">
      <button className="action" onClick={() => setSelected(null)}>← 게임 목록</button>
      <section className="panel space-y-4 text-center">
        <p className="text-sm font-bold text-ink-muted">{selected}</p>
        <h1 className="text-3xl font-bold">{selected === "NO.002" ? "15초 챌린지" : "빠른 손"}</h1>
        <p className="text-ink-muted">{finished ? "끝! 다음 이동 때 다시 도전해 보세요." : selected === "NO.002" ? `${seconds}초 동안 최대한 많이 탭하세요.` : "준비되면 아래 버튼을 눌러 보세요."}</p>
        <button className="mx-auto flex size-48 items-center justify-center rounded-full bg-ink text-4xl font-bold text-surface active:scale-95" onClick={() => !finished && setScore(value => value + 1)} disabled={finished} aria-label="탭해서 점수 올리기">{score}</button>
        <p className="text-sm text-ink-muted">탭 점수</p>
      </section>
    </main>;
  }

  return <main className="page space-y-6">
    <header className="space-y-2">
      <p className="text-sm font-bold tracking-[0.2em] text-accent-deep">TOYGAME</p>
      <h1 className="text-4xl font-bold leading-tight">잠깐의 틈에,<br />작은 게임 한 판.</h1>
      <p className="text-ink-muted">가족 설정 없이 로그인만 하면 바로 시작할 수 있어요.</p>
    </header>
    <section className="grid gap-3" aria-label="게임 목록">
      {games.map(game => <button key={game.id} className="panel flex items-center gap-4 text-left transition-transform active:scale-[.98]" onClick={() => start(game.id)}>
        <span className={`flex size-14 shrink-0 items-center justify-center rounded-2xl ${game.accent} text-sm font-black text-white`}>{game.id}</span>
        <span><strong className="block text-lg">{game.title}</strong><span className="text-sm text-ink-muted">{game.description}</span></span>
        <span className="ml-auto text-xl text-ink-muted" aria-hidden="true">›</span>
      </button>)}
    </section>
    <button className="action" onClick={logout}>로그아웃</button>
  </main>;
}
