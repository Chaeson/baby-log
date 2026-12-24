"use client";

import { useEffect, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { PushNotifications } from "@capacitor/push-notifications";
import { loadNotificationSettings, registerPushDevice, saveNotificationSettings, type ChildNotificationSettings, type NotificationSettings, type SupplementReminder } from "@/lib/api";
import type { Child } from "@/lib/api";

const feedingIntervals = [120, 180, 240, 360];

const defaults = (): ChildNotificationSettings => ({
  feeding: { enabled: false, intervalMinutes: 180 },
  health: { pee: false, poop: false },
  supplements: [],
});

export function NotificationSettingsPanel({ familyId, children }: { familyId: string; children: Child[] }) {
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void loadNotificationSettings(familyId, controller.signal).then(setSettings, () => setMessage("알림 설정을 불러오지 못했어요."));
    return () => controller.abort();
  }, [familyId]);

  function updateChild(childId: string, update: (value: ChildNotificationSettings) => ChildNotificationSettings) {
    setSettings((current) => current ? {
      ...current,
      children: { ...current.children, [childId]: update(current.children[childId] ?? defaults()) },
    } : current);
  }

  function editSupplement(childId: string, id: string, update: (value: SupplementReminder) => SupplementReminder) {
    updateChild(childId, (value) => ({
      ...value,
      supplements: value.supplements.map((supplement) => supplement.id === id ? update(supplement) : supplement),
    }));
  }

  async function save() {
    if (!settings || busy) return;
    if (Object.values(settings.children).some((value) => value.supplements.some((item) => !item.name.trim() || item.times.length === 0))) {
      setMessage("영양제 이름과 알림 시각을 입력해 주세요."); return;
    }
    setBusy(true); setMessage("");
    try {
      const result = await saveNotificationSettings(familyId, settings.children);
      setSettings(result); setMessage("알림 설정을 저장했어요.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "알림 설정을 저장하지 못했어요."); }
    finally { setBusy(false); }
  }

  async function enablePush() {
    if (busy) return;
    setBusy(true); setMessage("");
    try {
      if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== "ios") {
        setMessage("푸시 알림은 현재 iOS 앱에서 설정할 수 있어요."); return;
      }
      if (!settings?.pushAvailable) {
        setMessage("푸시 발송을 준비 중이에요. Apple 알림 인증과 AWS 설정이 완료되면 사용할 수 있어요."); return;
      }
      const deviceId = localStorage.getItem("babylog:push-device-id") ?? crypto.randomUUID();
      localStorage.setItem("babylog:push-device-id", deviceId);
      const listener = await PushNotifications.addListener("registration", (result) => {
        void registerPushDevice(familyId, { deviceId, token: result.value, platform: "ios" })
          .then((status) => setMessage(status.registered ? "이 기기에 알림을 연결했어요." : "푸시 발송 설정을 확인해 주세요."))
          .catch((error) => setMessage(error instanceof Error ? error.message : "이 기기를 알림에 연결하지 못했어요."));
      });
      const errorListener = await PushNotifications.addListener("registrationError", (error) => {
        void listener.remove(); void errorListener.remove();
        setMessage(`기기 푸시 등록에 실패했어요. ${error.error || "잠시 후 다시 시도해 주세요."}`);
      });
      const permission = await PushNotifications.checkPermissions();
      const result = permission.receive === "granted" ? permission : await PushNotifications.requestPermissions();
      if (result.receive !== "granted") {
        await listener.remove(); await errorListener.remove(); setMessage("기기 설정에서 BabyLog 알림을 허용해 주세요."); return;
      }
      await PushNotifications.register();
      window.setTimeout(() => { void listener.remove(); void errorListener.remove(); }, 15000);
      setMessage("기기 알림을 연결하고 있어요…");
    } catch (error) { setMessage(error instanceof Error ? error.message : "알림 권한을 설정하지 못했어요."); }
    finally { setBusy(false); }
  }

  if (!settings) return <section className="panel"><h2 className="font-bold">알림 설정</h2><p className="mt-2 text-sm text-ink-muted">{message || "설정을 불러오는 중…"}</p></section>;
  if (!settings.pushAvailable) return null;
  return <section className="panel space-y-4">
    <div><h2 className="text-lg font-bold">알림 설정</h2><p className="mt-1 text-sm text-ink-muted">잠금 화면에는 아이 이름과 건강 기록을 표시하지 않아요. 진료나 의료 조언을 대신하지 않아요.</p></div>
    {Capacitor.getPlatform() === "ios" && <button className="action primary w-full" disabled={busy} onClick={() => void enablePush()}>이 기기에서 푸시 알림 켜기</button>}
    {children.map((child) => {
      const value = settings.children[child.id] ?? defaults();
      return <article key={child.id} className="space-y-4 rounded-2xl border border-line p-4">
        <h3 className="font-bold">{child.name}</h3>
        <div className="space-y-3">
          <label className="flex min-h-12 items-center gap-3 text-sm font-semibold"><input className="size-5" type="checkbox" checked={value.feeding.enabled} onChange={(event) => updateChild(child.id, (current) => ({ ...current, feeding: { ...current.feeding, enabled: event.target.checked } }))} />수유 간격 알림</label>
          <label className="block text-sm">마지막 수유 기록 후 알림 시점
            <select aria-label={`${child.name} 수유 간격`} className="field mt-1" value={value.feeding.intervalMinutes} onChange={(event) => updateChild(child.id, (current) => ({ ...current, feeding: { ...current.feeding, intervalMinutes: Number(event.target.value) } }))}>
              {!feedingIntervals.includes(value.feeding.intervalMinutes) && (
                <option disabled value={value.feeding.intervalMinutes}>기존 설정 · {value.feeding.intervalMinutes}분</option>
              )}
              {feedingIntervals.map(minutes => (
                <option key={minutes} value={minutes}>{minutes / 60}시간</option>
              ))}
            </select>
          </label>
          <div className="space-y-2 border-t border-line pt-3">
            <p className="text-sm font-semibold">기록 확인 알림</p>
            <label className="flex min-h-11 items-center gap-3 text-sm"><input className="size-5" type="checkbox" checked={value.health.poop} onChange={(event) => updateChild(child.id, (current) => ({ ...current, health: { ...current.health, poop: event.target.checked } }))} />대변 기록이 12시간 없을 때 확인</label>
            <label className="flex min-h-11 items-center gap-3 text-sm"><input className="size-5" type="checkbox" checked={value.health.pee} onChange={(event) => updateChild(child.id, (current) => ({ ...current, health: { ...current.health, pee: event.target.checked } }))} />소변 기록이 6시간 없을 때 확인</label>
          </div>
          <div className="space-y-3 border-t border-line pt-3">
            <div className="flex items-center justify-between gap-2"><p className="text-sm font-semibold">영양제별 알림</p><button type="button" className="action" disabled={value.supplements.length >= 20} onClick={() => updateChild(child.id, (current) => ({ ...current, supplements: [...current.supplements, { id: crypto.randomUUID(), name: "", times: ["09:00"], enabled: true }] }))}>영양제 추가</button></div>
            {value.supplements.length === 0 && <p className="text-sm text-ink-muted">영양제마다 이름과 하루 알림 시각을 설정할 수 있어요.</p>}
            {value.supplements.map((supplement) => <div key={supplement.id} className="min-w-0 max-w-full space-y-2 rounded-xl bg-canvas p-3">
              <div className="flex items-center gap-2"><input aria-label="영양제 이름" className="field" maxLength={60} placeholder="예: 비타민 D" value={supplement.name} onChange={(event) => editSupplement(child.id, supplement.id, (current) => ({ ...current, name: event.target.value }))} /><button type="button" aria-label={`${supplement.name || "영양제"} 삭제`} className="action shrink-0" onClick={() => updateChild(child.id, (current) => ({ ...current, supplements: current.supplements.filter((item) => item.id !== supplement.id) }))}>삭제</button></div>
              <label className="flex min-h-10 items-center gap-3 text-sm"><input className="size-5" type="checkbox" checked={supplement.enabled} onChange={(event) => editSupplement(child.id, supplement.id, (current) => ({ ...current, enabled: event.target.checked }))} />알림 사용</label>
              {supplement.times.map((time, index) => (
                <label key={`${supplement.id}-${index}`} className="native-date-shell block text-sm">
                  알림 시각 {index + 1}
                  <input
                    aria-label={`${supplement.name || "영양제"} 알림 시각 ${index + 1}`}
                    className="field native-date-field mt-1"
                    type="time"
                    value={time}
                    onChange={event => {
                      const nextTime = event.currentTarget.value;
                      editSupplement(child.id, supplement.id, current => ({
                        ...current,
                        times: current.times.map((entry, i) => i === index ? nextTime : entry),
                      }));
                    }}
                  />
                </label>
              ))}
              <button type="button" className="action w-full" disabled={supplement.times.length >= 8} onClick={() => editSupplement(child.id, supplement.id, (current) => ({ ...current, times: [...current.times, "13:00"] }))}>알림 시각 추가</button>
              {supplement.times.length > 1 && <button type="button" className="action w-full" onClick={() => editSupplement(child.id, supplement.id, (current) => ({ ...current, times: current.times.slice(0, -1) }))}>마지막 시각 삭제</button>}
            </div>)}
          </div>
        </div>
      </article>;
    })}
    <button className="action primary w-full" disabled={busy} onClick={() => void save()}>{busy ? "처리 중…" : "알림 설정 저장"}</button>
    <p role="status" className="text-sm text-ink-muted">{message}</p>
  </section>;
}
