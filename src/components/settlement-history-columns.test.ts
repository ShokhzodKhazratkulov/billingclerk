import { describe, expect, it } from "vitest";
import {
  canUseSettlementLifecycle,
  canRequestSettlementVoid,
  canVoidSettlementStatus,
  earlierDraftBlockers,
  settlementPeriodLabel,
} from "./settlement-history-columns";
import type { Statement } from "./settlement-preview";

function statement(overrides: Partial<Statement>): Statement {
  return {
    id: "stmt",
    driverId: "driver1",
    driver: { name: "Pat" },
    periodStart: "2026-07-20T00:00:00.000Z",
    periodEnd: "2026-07-26T23:59:59.999Z",
    status: "Draft",
    lines: [],
    grossPayCents: 0,
    withheldCents: 0,
    payableCents: 0,
    ...overrides,
  };
}

describe("settlement history draft blockers", () => {
  it("maps a later Draft to the nearest earlier Draft for the same driver", () => {
    const older = statement({ id: "older" });
    const later = statement({
      id: "later",
      periodStart: "2026-07-27T00:00:00.000Z",
      periodEnd: "2026-08-02T23:59:59.999Z",
    });
    const otherDriverOlder = statement({
      id: "other-driver",
      driverId: "driver2",
      periodStart: "2026-07-13T00:00:00.000Z",
      periodEnd: "2026-07-19T23:59:59.999Z",
    });

    const blockers = earlierDraftBlockers([later, otherDriverOlder, older]);

    expect(blockers.get("later")?.id).toBe("older");
    expect(blockers.has("older")).toBe(false);
    expect(settlementPeriodLabel(older)).toBe("2026-07-20–2026-07-26");
  });

  it("allows the older Draft itself to be voided directly instead of finalize-then-void", () => {
    expect(canVoidSettlementStatus("Draft")).toBe(true);
    expect(canVoidSettlementStatus("Finalized")).toBe(true);
    expect(canVoidSettlementStatus("Paid")).toBe(true);
    expect(canVoidSettlementStatus("Voided")).toBe(false);
    expect(canRequestSettlementVoid(statement({ status: "Paid", payableCents: 1 }))).toBe(false);
    expect(canRequestSettlementVoid(statement({ status: "Paid", payableCents: 0 }))).toBe(true);
  });

  it("mirrors lifecycle PATCH roles so dispatchers can view but not mutate statements", () => {
    expect(canUseSettlementLifecycle("owner")).toBe(true);
    expect(canUseSettlementLifecycle("admin")).toBe(true);
    expect(canUseSettlementLifecycle("accountant")).toBe(true);
    expect(canUseSettlementLifecycle("dispatcher")).toBe(false);
    expect(canUseSettlementLifecycle("driver")).toBe(false);
    expect(canUseSettlementLifecycle("readonly")).toBe(false);
  });
});
