import { beforeEach, expect, it, vi } from "vitest";
import { FAMILY_STORAGE_KEY, ZONE_ID, loadWorkspace } from "./api";
import {
  clearCachedWorkspace, discardPreloadedWorkspace, preloadWorkspace, readCachedWorkspace,
  saveCachedWorkspace, savedFamilyId, takePreloadedWorkspace, type WorkspaceData,
} from "./workspace-cache";

vi.mock("./api", async (original) => ({ ...await original<typeof import("./api")>(), loadWorkspace: vi.fn() }));

const id = "12345678-1234-1234-1234-123456789012";
const today = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE_ID }).format(new Date());
const workspace = (date = today): WorkspaceData => ({
  family: { id, name: "우리 가족" },
  dashboard: { date, generatedAt: `${date}T03:00:00Z`, familyName: "우리 가족", children: [] },
  formulaInventory: { activeCan: null },
});

beforeEach(() => {
  vi.mocked(loadWorkspace).mockReset();
  discardPreloadedWorkspace();
});

it("returns the dashboard saved today for the same family", () => {
  saveCachedWorkspace(workspace());

  expect(readCachedWorkspace(id)).toEqual(workspace());
});

it("does not show another family's saved dashboard", () => {
  saveCachedWorkspace(workspace());

  expect(readCachedWorkspace("another-family")).toBeNull();
});

it("does not show a dashboard saved on an earlier day", () => {
  saveCachedWorkspace(workspace("2020-01-01"));

  expect(readCachedWorkspace(id)).toBeNull();
});

it("ignores saved data that is corrupted or has an unexpected shape", () => {
  localStorage.setItem("twinlog:workspace:v1", "{not json");
  expect(readCachedWorkspace(id)).toBeNull();

  localStorage.setItem("twinlog:workspace:v1", JSON.stringify({ family: { id } }));
  expect(readCachedWorkspace(id)).toBeNull();
});

it("removes the saved dashboard when cleared", () => {
  saveCachedWorkspace(workspace());

  clearCachedWorkspace();

  expect(readCachedWorkspace(id)).toBeNull();
});

it("reads the connected family ID", () => {
  expect(savedFamilyId()).toBeNull();
  localStorage.setItem(FAMILY_STORAGE_KEY, id);
  expect(savedFamilyId()).toBe(id);
});

it("hands a preloaded workspace to the first taker only", async () => {
  vi.mocked(loadWorkspace).mockResolvedValue(workspace());

  preloadWorkspace(id);

  await expect(takePreloadedWorkspace(id)).resolves.toEqual(workspace());
  expect(takePreloadedWorkspace(id)).toBeNull();
  expect(loadWorkspace).toHaveBeenCalledOnce();
});

it("does not hand over a workspace preloaded for another family or discarded", () => {
  vi.mocked(loadWorkspace).mockRejectedValue(new Error("offline"));

  preloadWorkspace(id);
  expect(takePreloadedWorkspace("another-family")).toBeNull();

  preloadWorkspace(id);
  discardPreloadedWorkspace();
  expect(takePreloadedWorkspace(id)).toBeNull();
});
