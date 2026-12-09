import { describe, expect, it } from "vitest";
import { buildNavBadgeRecord, operationsUnreadBadgeEnabled } from "./use-nav-badges";

describe("buildNavBadgeRecord", () => {
  it("maps counts to the corresponding route badges", () => {
    const record = buildNavBadgeRecord({
      unassigned: 4,
      overdue: 2,
      inboxOpen: 7,
      compliance: 1,
      operationsUnread: 5,
    });

    expect(record).toEqual({
      "/dispatch": 4,
      "/billing": 2,
      "/decisions": 7,
      "/compliance": 1,
      "/inbox": 5,
    });
  });

  it("handles zero counts gracefully", () => {
    const record = buildNavBadgeRecord({
      unassigned: 0,
      overdue: 0,
      inboxOpen: 0,
      compliance: 0,
      operationsUnread: 0,
    });

    expect(record).toEqual({
      "/dispatch": 0,
      "/billing": 0,
      "/decisions": 0,
      "/compliance": 0,
      "/inbox": 0,
    });
  });

  it("keys the decisions queue and driver-message badges separately (they must never collide)", () => {
    const record = buildNavBadgeRecord({
      unassigned: 0,
      overdue: 0,
      inboxOpen: 3,
      compliance: 0,
      operationsUnread: 9,
    });

    expect(record["/decisions"]).toBe(3);
    expect(record["/inbox"]).toBe(9);
    expect(record["/decisions"]).not.toBe(record["/inbox"]);
  });
});

describe("operationsUnreadBadgeEnabled (the badge 403-loop guard)", () => {
  it("is enabled for roles the server actually grants /inbox to", () => {
    expect(operationsUnreadBadgeEnabled("owner")).toBe(true);
    expect(operationsUnreadBadgeEnabled("admin")).toBe(true);
    expect(operationsUnreadBadgeEnabled("dispatcher")).toBe(true);
  });

  it("is disabled for roles the server 403s — never poll an endpoint you're refused", () => {
    expect(operationsUnreadBadgeEnabled("accountant")).toBe(false);
    expect(operationsUnreadBadgeEnabled("driver")).toBe(false);
    expect(operationsUnreadBadgeEnabled("readonly")).toBe(false);
    expect(operationsUnreadBadgeEnabled(undefined)).toBe(false);
  });
});
