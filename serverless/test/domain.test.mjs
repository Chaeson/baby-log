import test from "node:test";
import assert from "node:assert/strict";
import { eventKey, minutesBetween, seoulDayBounds } from "../src/domain.mjs";

test("Seoul day boundaries are represented in UTC", () => {
  assert.deepEqual(seoulDayBounds("2026-11-18"), {
    from: "2026-11-17T15:00:00.000Z",
    to: "2026-11-18T15:00:00.000Z",
  });
});

test("event keys preserve chronological ISO ordering", () => {
  assert.ok(eventKey("2026-01-01T00:00:00.000Z", "b") < eventKey("2026-01-02T00:00:00.000Z", "a"));
});

test("duration rounds down and never becomes negative", () => {
  assert.equal(minutesBetween("2026-01-01T00:00:00Z", "2026-01-01T00:01:59Z"), 1);
  assert.equal(minutesBetween("2026-01-01T00:01:00Z", "2026-01-01T00:00:00Z"), 0);
});
