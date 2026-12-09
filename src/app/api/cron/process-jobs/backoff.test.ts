import { describe, it, expect } from "vitest";
import {
  backoffMs,
  ingestionUnitCapacity,
  ingestionUnitReservationMs,
  rotateOrganizationsForFairness,
  INGESTION_UNIT_RESERVATION_MS,
} from "@/lib/telegram/process-jobs-budget";

/**
 * backoffMs() is the load-bearing math behind the queue's exponential backoff.
 * It needs no DB, so unit-test it directly (the claim-query gate that USES it is
 * integration-level and deferred). Jitter is ±10%, so assert bounds, not exact.
 */
describe("backoffMs", () => {
  const BASE = 60_000;
  const MAX = 30 * 60_000;

  it("grows exponentially: ~60s, ~120s, ~240s per attempt", () => {
    // rand=0.5 → jitter factor 1.0 (the midpoint), so we get the clean exp value.
    expect(backoffMs(1, () => 0.5)).toBe(BASE); // 60s
    expect(backoffMs(2, () => 0.5)).toBe(BASE * 2); // 120s
    expect(backoffMs(3, () => 0.5)).toBe(BASE * 4); // 240s
  });

  it("stays within ±10% jitter bounds for any rand in [0,1)", () => {
    for (const r of [0, 0.25, 0.5, 0.75, 0.999]) {
      const v = backoffMs(2, () => r);
      const exp = BASE * 2;
      expect(v).toBeGreaterThanOrEqual(Math.round(exp * 0.9));
      expect(v).toBeLessThanOrEqual(Math.round(exp * 1.1));
    }
  });

  it("never exceeds the 30-min ceiling even at high attempts (jitter before cap)", () => {
    for (const attempt of [10, 20, 50]) {
      // max jitter (+10%) must still be clamped to MAX, not MAX*1.1.
      expect(backoffMs(attempt, () => 0.999)).toBeLessThanOrEqual(MAX);
    }
  });

  it("treats attempt<=1 as the base (no negative exponent)", () => {
    expect(backoffMs(0, () => 0.5)).toBe(BASE);
    expect(backoffMs(-5, () => 0.5)).toBe(BASE);
  });
});

describe("ingestionUnitCapacity", () => {
  it("starts only whole units that fit before the route deadline", () => {
    const now = 1_000_000;
    expect(ingestionUnitCapacity(now, now + INGESTION_UNIT_RESERVATION_MS - 1)).toBe(0);
    expect(ingestionUnitCapacity(now, now + INGESTION_UNIT_RESERVATION_MS)).toBe(1);
    expect(ingestionUnitCapacity(now, now + INGESTION_UNIT_RESERVATION_MS * 3 + 1)).toBe(3);
  });

  it("returns zero once the deadline has passed", () => {
    expect(ingestionUnitCapacity(10_001, 10_000)).toBe(0);
  });
});

describe("ingestionUnitReservationMs", () => {
  it("reserves the composed two-chunk worst case for a four-page album", () => {
    expect(ingestionUnitReservationMs(1, false)).toBe(110_000);
    expect(ingestionUnitReservationMs(2, true)).toBe(120_000);
    expect(ingestionUnitReservationMs(4, true)).toBe(165_000);
    expect(ingestionUnitReservationMs(5, true)).toBe(20_000);
  });
});

describe("rotateOrganizationsForFairness", () => {
  it("rotates the first tenant on each cron bucket without dropping any tenant", () => {
    const orgs = ["a", "b", "c"];
    expect(rotateOrganizationsForFairness(orgs, 0)).toEqual(["a", "b", "c"]);
    expect(rotateOrganizationsForFairness(orgs, 60_000)).toEqual(["b", "c", "a"]);
    expect(rotateOrganizationsForFairness(orgs, 120_000)).toEqual(["c", "a", "b"]);
    expect(orgs).toEqual(["a", "b", "c"]);
  });
});
