const SEOUL_OFFSET_MS = 9 * 60 * 60 * 1000;

export function uuid() {
  return crypto.randomUUID();
}

export function nowIso() {
  return new Date().toISOString();
}

export function seoulDate(value = new Date()) {
  return new Date(value.getTime() + SEOUL_OFFSET_MS).toISOString().slice(0, 10);
}

export function seoulDayBounds(date = seoulDate()) {
  const from = new Date(`${date}T00:00:00+09:00`);
  const to = new Date(from.getTime() + 86_400_000);
  return { from: from.toISOString(), to: to.toISOString() };
}

export function eventKey(occurredAt, id) {
  return `EVENT#${occurredAt}#${id}`;
}

export function publicChild(item) {
  return {
    id: item.id,
    name: item.name,
    nickname: item.nickname ?? null,
    birthOrder: item.birthOrder,
    birthDate: item.birthDate ?? null,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

export function problem(status, detail) {
  const error = new Error(detail);
  error.status = status;
  return error;
}

export function requireUuid(value, name) {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw problem(400, `${name} must be a UUID`);
  }
  return value;
}

export function requireString(value, name, max = 100) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized || normalized.length > max) throw problem(400, `${name} is invalid`);
  return normalized;
}

export function requireNumber(value, name, min, max) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw problem(400, `${name} is invalid`);
  }
  return value;
}

export function requireInstant(value, name) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value)) throw problem(400, `${name} is invalid`);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw problem(400, `${name} is invalid`);
  return date.toISOString();
}

export function requireDate(value, name) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw problem(400, `${name} is invalid`);
  const normalized = new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10);
  if (normalized !== value) throw problem(400, `${name} is invalid`);
  return value;
}

export function clampMemo(value) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || value.length > 1000) throw problem(400, "memo is invalid");
  return value.trim() || null;
}

export function minutesBetween(from, to) {
  return Math.max(0, Math.floor((new Date(to) - new Date(from)) / 60_000));
}
