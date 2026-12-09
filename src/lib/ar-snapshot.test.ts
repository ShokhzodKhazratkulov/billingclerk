import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * ArSnapshot writer (Phase C). Tests:
 *  - the capture GATE (first N UTC days of a month; skip otherwise; skip if a row
 *    for the closing month already exists),
 *  - the closingMonthKey math (prior UTC month, year rollover),
 *  - the INVARIANT: stored bucket cents equal arAging() output VERBATIM over the
 *    same synthetic loads (fed the frozen `now`), and openInvoiceCount matches the
 *    non-Paid open-invoice count.
 *
 * Seam: captureAndPersistArSnapshot reads/writes inside withOrg. We mock withOrg
 * with a fake tx exposing arSnapshot.findUnique + arSnapshot.createMany and load.
 * findMany, capturing the createMany payload so we can assert on the persisted cents.
 * arAging itself is the REAL function (imported, not mocked) — the whole point is
 * that the snapshot uses it, so we compare against its real output.
 */

// --- withOrg seam: run the callback with a per-org fake tx ------------------
type FakeTx = {
  arSnapshot: {
    findUnique: (...a: unknown[]) => unknown;
    createMany: (...a: unknown[]) => unknown;
  };
  load: { findMany: (...a: unknown[]) => unknown };
};
let fakeTx: FakeTx;
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) => fn(fakeTx),
}));

import {
  captureAndPersistArSnapshot,
  isArSnapshotCaptureDay,
  closingMonthKey,
  AR_SNAPSHOT_CAPTURE_WINDOW_DAYS,
} from "./ar-snapshot";
import { arAging, type LoadLike } from "./dashboard-metrics";

const findUnique = vi.fn();
const createMany = vi.fn();
const loadFindMany = vi.fn();

beforeEach(() => {
  findUnique.mockReset().mockResolvedValue(null); // default: no existing row
  createMany.mockReset().mockResolvedValue({ count: 1 });
  loadFindMany.mockReset().mockResolvedValue([]);
  fakeTx = {
    arSnapshot: { findUnique, createMany },
    load: { findMany: loadFindMany },
  };
});

describe("isArSnapshotCaptureDay / closingMonthKey", () => {
  it("captures on days 1..N of a month, not after", () => {
    expect(AR_SNAPSHOT_CAPTURE_WINDOW_DAYS).toBe(3);
    expect(isArSnapshotCaptureDay(new Date("2026-07-01T08:00:00Z"))).toBe(true);
    expect(isArSnapshotCaptureDay(new Date("2026-07-03T23:00:00Z"))).toBe(true);
    expect(isArSnapshotCaptureDay(new Date("2026-07-04T00:00:00Z"))).toBe(false);
    expect(isArSnapshotCaptureDay(new Date("2026-07-15T08:00:00Z"))).toBe(false);
  });

  it("closingMonthKey = first day of the PRIOR UTC month (early July -> Jun 1)", () => {
    expect(closingMonthKey(new Date("2026-07-02T08:00:00Z")).toISOString()).toBe(
      "2026-06-01T00:00:00.000Z"
    );
  });

  it("closingMonthKey rolls the year over (early Jan -> Dec 1 of prior year)", () => {
    expect(closingMonthKey(new Date("2026-01-01T08:00:00Z")).toISOString()).toBe(
      "2025-12-01T00:00:00.000Z"
    );
  });
});

describe("captureAndPersistArSnapshot — gate", () => {
  it("no-op (null, no createMany) when today is past the capture window", async () => {
    const res = await captureAndPersistArSnapshot("orgA", new Date("2026-07-10T08:00:00Z"));
    expect(res).toBeNull();
    expect(createMany).not.toHaveBeenCalled();
    expect(loadFindMany).not.toHaveBeenCalled();
  });

  it("no-op (null, no createMany) when a snapshot for the closing month already exists", async () => {
    findUnique.mockResolvedValue({ id: "existing" });
    const res = await captureAndPersistArSnapshot("orgA", new Date("2026-07-01T08:00:00Z"));
    expect(res).toBeNull();
    expect(createMany).not.toHaveBeenCalled();
    expect(loadFindMany).not.toHaveBeenCalled();
  });

  it("inserts and returns monthKey on a window day with no existing row", async () => {
    const now = new Date("2026-07-02T08:00:00Z");
    const res = await captureAndPersistArSnapshot("orgA", now);
    expect(res?.toISOString()).toBe("2026-06-01T00:00:00.000Z");
    expect(createMany).toHaveBeenCalledTimes(1);
  });

  it("returns null when a concurrent capture wins the unique month", async () => {
    createMany.mockResolvedValue({ count: 0 });
    expect(await captureAndPersistArSnapshot("orgA", new Date("2026-07-02T08:00:00Z"))).toBeNull();
    expect(createMany).toHaveBeenCalledTimes(1);
  });

  it("propagates database failures instead of treating them as a captured month", async () => {
    const failure = new Error("database unavailable");
    createMany.mockRejectedValue(failure);
    await expect(captureAndPersistArSnapshot("orgA", new Date("2026-07-02T08:00:00Z"))).rejects.toBe(failure);
  });
});

describe("captureAndPersistArSnapshot — buckets come from arAging() verbatim", () => {
  const now = new Date("2026-07-02T00:00:00Z");

  // Synthetic loads: one current (due in future), one 45d overdue (d31_60), one
  // 100d overdue (d90plus), one Paid (excluded from open AR).
  const loads: LoadLike[] = [
    { status: "Delivered", financials: { grossRate: 100_00, invoiceStatus: "Sent", dueDate: "2026-08-01T00:00:00Z", paidDate: null } },
    { status: "Delivered", financials: { grossRate: 200_00, invoiceStatus: "Overdue", dueDate: "2026-05-18T00:00:00Z", paidDate: null } },
    { status: "Delivered", financials: { grossRate: 300_00, invoiceStatus: "Sent", dueDate: "2026-03-24T00:00:00Z", paidDate: null } },
    { status: "Delivered", financials: { grossRate: 999_00, invoiceStatus: "Paid", dueDate: "2026-05-01T00:00:00Z", paidDate: "2026-05-10T00:00:00Z" } },
  ];

  beforeEach(() => {
    // The writer selects the complete remaining-balance shape; our fake returns
    // the same shape (extra fields harmless).
    loadFindMany.mockResolvedValue(loads);
  });

  it("stores cents EQUAL to arAging(loads, now) and asOf/monthKey correct", async () => {
    const expected = arAging(loads, now.getTime());

    await captureAndPersistArSnapshot("orgA", now);
    expect(createMany).toHaveBeenCalledTimes(1);
    const arg = createMany.mock.calls[0][0] as {
      skipDuplicates: boolean;
      data: Record<string, unknown>;
    };
    const c = arg.data;

    expect(c.currentCents).toBe(expected.current);
    expect(c.d31_60Cents).toBe(expected.d31_60);
    expect(c.d61_90Cents).toBe(expected.d61_90);
    expect(c.d90plusCents).toBe(expected.d90plus);
    expect(c.overdueCents).toBe(expected.overdue);
    expect(c.totalCents).toBe(expected.total);
    // overdue = d31_60 + d61_90 + d90plus (arAging invariant)
    expect(c.overdueCents).toBe(expected.d31_60 + expected.d61_90 + expected.d90plus);
    // open-invoice count excludes the Paid row (3 of 4).
    expect(c.openInvoiceCount).toBe(3);
    // asOf is the frozen now; monthKey is the closing month.
    expect((c.asOf as Date).toISOString()).toBe(now.toISOString());
    expect((c.monthKey as Date).toISOString()).toBe("2026-06-01T00:00:00.000Z");
    expect(c.orgId).toBe("orgA");
    expect(arg.skipDuplicates).toBe(true);
  });

  it("a COD load is excluded from buckets AND openInvoiceCount (owner rule — off the AR books)", async () => {
    // OWNER RULE (locked): a COD load is cash-at-delivery, off the AR books. It must
    // move neither the aging bucket cents (arAging via countsForMoney) NOR the
    // snapshot's openInvoiceCount (local isOpenInvoice) — otherwise the historical
    // AR aging would silently include cash loads that are collected off-system.
    const withCod: LoadLike[] = [
      ...loads,
      { status: "Delivered", paymentMethod: "COD", financials: { grossRate: 700_00, invoiceStatus: "Overdue", dueDate: "2026-03-10T00:00:00Z", paidDate: null } },
    ];
    loadFindMany.mockResolvedValue(withCod);
    const expected = arAging(withCod, now.getTime());

    await captureAndPersistArSnapshot("orgA", now);
    const c = (createMany.mock.calls[0][0] as { data: Record<string, unknown> }).data;

    // Buckets equal arAging over the SAME set (both drop the COD load).
    expect(c.totalCents).toBe(expected.total);
    expect(c.overdueCents).toBe(expected.overdue);
    // Still 3 open BILL/untagged loads — the COD load did NOT bump the count.
    expect(c.openInvoiceCount).toBe(3);
  });

  it("persists the remaining 35000 cents for a partially paid/write-off invoice", async () => {
    loadFindMany.mockResolvedValue([{
      status: "Delivered",
      paymentMethod: "BILL",
      financials: {
        grossRate: 100_000,
        paidAmountCents: 60_000,
        writeOffCents: 5_000,
        invoiceStatus: "Overdue",
        dueDate: "2026-05-18T00:00:00Z",
        paidDate: null,
      },
    } satisfies LoadLike]);

    await captureAndPersistArSnapshot("orgA", now);

    expect(loadFindMany).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.objectContaining({
        financials: {
          select: expect.objectContaining({
            grossRate: true,
            paidAmountCents: true,
            writeOffCents: true,
          }),
        },
      }),
    }));
    const persisted = (createMany.mock.calls[0][0] as {
      data: Record<string, unknown>;
    }).data;
    expect(persisted.totalCents).toBe(35_000);
    expect(persisted.d31_60Cents).toBe(35_000);
    expect(persisted.openInvoiceCount).toBe(1);
  });

  it("preserves an issued invoice after its load is cancelled", async () => {
    const withCancelled: LoadLike[] = [
      ...loads,
      { status: "Cancelled", financials: { grossRate: 500_00, invoiceStatus: "Overdue", dueDate: "2026-03-01T00:00:00Z", paidDate: null } },
    ];
    loadFindMany.mockResolvedValue(withCancelled);
    const expected = arAging(withCancelled, now.getTime());

    await captureAndPersistArSnapshot("orgA", now);
    const c = (createMany.mock.calls[0][0] as { data: Record<string, unknown> }).data;

    // Future captures and live AR use the same approved cancellation rule.
    expect(c.totalCents).toBe(expected.total);
    expect(c.overdueCents).toBe(expected.overdue);
    // The cancelled invoice remains an open debt.
    expect(c.openInvoiceCount).toBe(4);
  });
});
