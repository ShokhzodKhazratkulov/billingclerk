import { describe, expect, it } from "vitest";
import {
  DRIVERLESS_LEVELS,
  INSPECTION_TIME_RE,
  ROADSIDE_LEVELS,
  ROADSIDE_LEVEL_LABELS,
  ROADSIDE_STATUSES,
  ROADSIDE_STATUS_ACTIONS,
  ROADSIDE_STATUS_LABELS,
  ROADSIDE_TRANSITIONS,
  ROADSIDE_UNIT_TYPES,
  ROADSIDE_UNIT_TYPE_LABELS,
  levelRequiresDriver,
  nextStatus,
  violationsMutable,
  type RoadsideStatus,
  type RoadsideTransition,
} from "./vocabulary";

/**
 * §8.12 — the vocabulary's own contract. The transition table is asserted
 * EXHAUSTIVELY against a literal 9-cell expectation (C-25): a new status or
 * transition member fails loudly here rather than silently inheriting `null`.
 */
describe("roadside vocabulary", () => {
  it("has a label for all 8 FMCSA levels", () => {
    expect(ROADSIDE_LEVELS).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    for (const level of ROADSIDE_LEVELS) {
      expect(ROADSIDE_LEVEL_LABELS[level]).toMatch(new RegExp(`^Level ${level} ·`));
    }
  });

  it("DRIVERLESS_LEVELS is a subset of the levels and is exactly {5} (the FMCSA Vehicle-Only level)", () => {
    for (const level of DRIVERLESS_LEVELS) expect(ROADSIDE_LEVELS).toContain(level);
    expect([...DRIVERLESS_LEVELS]).toEqual([5]);
    expect(levelRequiresDriver(5)).toBe(false);
    for (const level of [1, 2, 3, 4, 6, 7, 8]) expect(levelRequiresDriver(level)).toBe(true);
  });

  it("every status and unit type has a human label", () => {
    for (const status of ROADSIDE_STATUSES) expect(ROADSIDE_STATUS_LABELS[status]).toBeTruthy();
    for (const unit of ROADSIDE_UNIT_TYPES) expect(ROADSIDE_UNIT_TYPE_LABELS[unit]).toBeTruthy();
  });

  it("nextStatus is EXHAUSTIVELY the literal 9-cell table (C-25) — a new member fails loudly", () => {
    const expected: Record<RoadsideTransition, Record<RoadsideStatus, RoadsideStatus | null>> = {
      certify: { Open: "CorrectionCertified", CorrectionCertified: null, Closed: null },
      close: { Open: "Closed", CorrectionCertified: "Closed", Closed: null },
      reopen: { Open: null, CorrectionCertified: "Open", Closed: "Open" },
    };
    const actual: Record<string, Record<string, RoadsideStatus | null>> = {};
    for (const action of ROADSIDE_TRANSITIONS) {
      actual[action] = {};
      for (const from of ROADSIDE_STATUSES) actual[action][from] = nextStatus(from, action);
    }
    expect(actual).toEqual(expected);
    // 3 × 3 cells, no more, no less — the statuses and transitions arrays ARE the axes.
    expect(ROADSIDE_STATUSES).toHaveLength(3);
    expect(ROADSIDE_TRANSITIONS).toHaveLength(3);
  });

  it("violationsMutable is true ONLY for Open", () => {
    expect(ROADSIDE_STATUSES.filter(violationsMutable)).toEqual(["Open"]);
  });

  it("ROADSIDE_STATUS_ACTIONS is a strict subset of ROADSIDE_TRANSITIONS and excludes certify (certify has its own route)", () => {
    for (const action of ROADSIDE_STATUS_ACTIONS) expect(ROADSIDE_TRANSITIONS).toContain(action);
    expect(ROADSIDE_STATUS_ACTIONS.length).toBeLessThan(ROADSIDE_TRANSITIONS.length);
    expect(ROADSIDE_STATUS_ACTIONS as readonly string[]).not.toContain("certify");
    expect([...ROADSIDE_STATUS_ACTIONS]).toEqual(["close", "reopen"]);
  });

  it("INSPECTION_TIME_RE accepts a 24h HH:MM clock and rejects everything else", () => {
    for (const ok of ["00:00", "23:59", "14:35", "09:05"]) expect(INSPECTION_TIME_RE.test(ok), ok).toBe(true);
    for (const bad of ["24:00", "9:30", "09:60", "1435", "14:35:00", "", "noon"]) {
      expect(INSPECTION_TIME_RE.test(bad), bad).toBe(false);
    }
  });
});
