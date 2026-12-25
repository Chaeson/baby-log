import { FAMILY_STORAGE_KEY, ZONE_ID, loadWorkspace } from "./api";
import { WORKSPACE_CACHE_KEY as CACHE_KEY } from "./storage-keys";

export type WorkspaceData = Awaited<ReturnType<typeof loadWorkspace>>;

// The last dashboard is kept on this device so reopening the app can show it
// immediately while the current records load in the background.

const todayInZone = () => new Intl.DateTimeFormat("en-CA", { timeZone: ZONE_ID }).format(new Date());

function isWorkspaceData(value: unknown): value is WorkspaceData {
  if (typeof value !== "object" || value === null) return false;
  const { family, dashboard, formulaInventory } = value as Partial<WorkspaceData>;
  return typeof family?.id === "string" && typeof family.name === "string" &&
    typeof dashboard?.date === "string" && Array.isArray(dashboard.children) &&
    typeof formulaInventory === "object" && formulaInventory !== null;
}

export function savedFamilyId(): string | null {
  try { return localStorage.getItem(FAMILY_STORAGE_KEY); } catch { return null; }
}

/** Returns the saved dashboard only for the same family and the same day, so yesterday's totals never pose as today's. */
export function readCachedWorkspace(familyId: string): WorkspaceData | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const saved: unknown = JSON.parse(raw);
    if (!isWorkspaceData(saved) || saved.family.id !== familyId || saved.dashboard.date !== todayInZone()) return null;
    return saved;
  } catch {
    return null;
  }
}

export function saveCachedWorkspace(workspace: WorkspaceData) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(workspace)); } catch { /* The next launch simply loads from the server. */ }
}

export function clearCachedWorkspace() {
  try { localStorage.removeItem(CACHE_KEY); } catch { /* Storage may be unavailable. */ }
}

let preloaded: { familyId: string; promise: Promise<WorkspaceData> } | null = null;

/** Starts the family requests while the login is still being confirmed. */
export function preloadWorkspace(familyId: string) {
  const promise = loadWorkspace(familyId);
  // Whoever takes the promise reports the failure; an untaken one must not surface as unhandled.
  promise.catch(() => undefined);
  preloaded = { familyId, promise };
}

export function takePreloadedWorkspace(familyId: string): Promise<WorkspaceData> | null {
  const current = preloaded;
  preloaded = null;
  return current?.familyId === familyId ? current.promise : null;
}

export function discardPreloadedWorkspace() {
  preloaded = null;
}
