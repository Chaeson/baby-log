"use client";

import { useRef, useState } from "react";
import { request, type FormulaCan, type FormulaProduct } from "@/lib/api";

export function FormulaSettings({ familyId, onChanged }: { familyId: string; onChanged: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [canWeightG, setCanWeightG] = useState("800");
  const [scoopWeightG, setScoopWeightG] = useState("4.3");
  const [waterMlPerScoop, setWaterMlPerScoop] = useState("30");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const saving = useRef(false);

  async function save() {
    if (saving.current) return;
    saving.current = true; setBusy(true); setMessage(null);
    try {
      const product = await request<FormulaProduct>(`/families/${familyId}/formula-products`, {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(), canWeightG: Number(canWeightG), scoopWeightG: Number(scoopWeightG),
          waterMlPerScoop: Number(waterMlPerScoop),
        }),
      });
      await request<FormulaCan>(`/families/${familyId}/formula-cans`, {
        method: "POST", body: JSON.stringify({ productId: product.id }),
      });
      await onChanged();
      setMessage("분유 제품을 저장하고 새 캔을 열었어요.");
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "분유 정보를 저장하지 못했어요.");
    } finally { saving.current = false; setBusy(false); }
  }

  const valid = name.trim() && Number(canWeightG) > 0 && Number(scoopWeightG) > 0 && Number(waterMlPerScoop) > 0;
  return <form className="panel space-y-3" onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <div><h2 className="font-bold">분유 캔 설정</h2><p className="mt-1 text-sm text-ink-muted">새 캔을 열면 이전 캔은 자동으로 종료되고 이후 수유부터 예상 사용량을 계산해요.</p></div>
    <label className="block">분유 제품명<input aria-label="분유 제품명" className="field mt-2" required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} placeholder="예: 앱솔루트 1단계" /></label>
    <div className="grid grid-cols-2 gap-3">
      <label className="block">한 캔 용량 (g)<input aria-label="한 캔 용량" type="number" inputMode="decimal" min="1" max="10000" step="0.1" className="field mt-2" required value={canWeightG} onChange={(event) => setCanWeightG(event.target.value)} /></label>
      <label className="block">한 스푼 무게 (g)<input aria-label="한 스푼 무게" type="number" inputMode="decimal" min="0.001" max="100" step="0.001" className="field mt-2" required value={scoopWeightG} onChange={(event) => setScoopWeightG(event.target.value)} /></label>
      <label className="col-span-2 block">한 스푼 기준 물 (ml)<input aria-label="한 스푼 기준 물" type="number" inputMode="numeric" min="1" max="1000" className="field mt-2" required value={waterMlPerScoop} onChange={(event) => setWaterMlPerScoop(event.target.value)} /></label>
    </div>
    <button className="action primary w-full" disabled={busy || !valid}>{busy ? "저장 중…" : "제품 저장하고 새 캔 열기"}</button>
    {message && <p role="status" className="text-sm">{message}</p>}
  </form>;
}
