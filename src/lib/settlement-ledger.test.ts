import { describe, it, expect, vi } from "vitest";

// Pure-calc + tx-mocked tests — stub the db import so the module stays
// side-effect-free (mirrors settlement.test.ts / bill-sync.test.ts).
vi.mock("@/lib/db", () => ({ default: {} }));

import { settlementResponse, prepareFinalizeLedger, hasLaterLedgerDependency } from "./settlement-ledger";
import type { Prisma } from "@prisma/client";

// Minimal fake tx — only the surface prepareFinalizeLedger/hasLaterLedgerDependency
// touch: tx.$queryRaw (tagged template) and tx.settlement.findFirst.
function fakeTx(over: { queryRaw?: unknown[]; settlementFindFirst?: unknown } = {}) {
  const queryRaw = vi.fn().mockResolvedValue(over.queryRaw ?? []);
  const settlementFindFirst = vi.fn().mockResolvedValue(over.settlementFindFirst ?? null);
  return {
    $queryRaw: queryRaw,
    settlement: { findFirst: settlementFindFirst },
  } as unknown as Prisma.TransactionClient & {
    $queryRaw: ReturnType<typeof vi.fn>;
    settlement: { findFirst: ReturnType<typeof vi.fn> };
  };
}

const CURRENT = {
  orgId: "org1",
  driverId: "drv_1",
  periodStart: new Date("2026-07-06T00:00:00.000Z"),
  periodEnd: new Date("2026-07-12T23:59:59.999Z"),
  lines: [
    { kind: "load", amountCents: 100_000 },
    { kind: "deduction", amountCents: 20_000 },
  ],
};

function expectLedgerValues(result: Awaited<ReturnType<typeof prepareFinalizeLedger>>) {
  if ("orderBlocker" in result) throw new Error(`unexpected blocker ${result.orderBlocker.id}`);
  return result;
}

describe("settlementResponse — legacy vs v1 payable source (ledgerVersion guard)", () => {
  // This is the exact tripwire for the 2026-07-21 UAT finding: a PRE-ledger
  // Finalized settlement (finalized before the 2026-07-17 carry-forward deploy)
  // carries a stale stored payoutCents=0 with ledgerVersion=NULL. The response
  // MUST ignore that stored 0 and recompute payable from the (immutable) lines,
  // so every downstream consumer (list/detail responses, CSV export, YTD,
  // statement VM, QBO bill push) counts the driver's real pay. Line 17 of
  // settlement-ledger.ts is the whole guard; before this block it was untested.
  const loadLines = (cents: number) => [{ kind: "load", amountCents: cents }];

  it("LEGACY (ledgerVersion null): ignores stored payoutCents, recomputes payable from lines", () => {
    // Mirrors prod row cmrfcqr0u… — payoutCents stored 0, 20 load lines Σ 556_850.
    const out = settlementResponse({
      ledgerVersion: null,
      payoutCents: 0, // stale legacy artifact — must NOT be trusted
      lines: loadLines(556_850),
    });
    expect(out.payableCents).toBe(556_850); // recomputed from lines, not the stored 0
    expect(out.netPayCents).toBe(556_850);
  });

  it("LEGACY (ledgerVersion undefined): same recompute path — no stored value trusted", () => {
    const out = settlementResponse({ lines: loadLines(123_400) });
    expect(out.payableCents).toBe(123_400);
  });

  it("V1 (ledgerVersion === 1): trusts the stored payoutCents even when it differs from line totals", () => {
    // The v1 ledger stores the carry-forward-settled payout, which can legitimately
    // differ from the raw line sum (opening balance applied). Stored value wins.
    const out = settlementResponse({
      ledgerVersion: 1,
      payoutCents: 75_000, // opening balance drew this down below the 80_000 line sum
      lines: loadLines(80_000),
    });
    expect(out.payableCents).toBe(75_000); // stored wins for v1
  });

  it("V1 with matching values: payable equals both (no ambiguity for the common case)", () => {
    const out = settlementResponse({
      ledgerVersion: 1,
      payoutCents: 419_950,
      lines: loadLines(419_950),
    });
    expect(out.payableCents).toBe(419_950);
  });
});

describe("prepareFinalizeLedger — opening balance seed", () => {
  it("seeds opening from the latest Finalized/Paid closing balance when previous ledgerVersion===1", async () => {
    const tx = fakeTx({
      queryRaw: [{
        id: "stmt_previous",
        status: "Finalized",
        periodStart: new Date("2026-06-22T00:00:00.000Z"),
        ledgerVersion: 1,
        openingBalanceCents: 0,
        closingBalanceCents: -5_000,
        periodEnd: new Date("2026-06-28T23:59:59.000Z"),
      }],
    });

    const result = await prepareFinalizeLedger(tx, CURRENT);
    const ledger = expectLedgerValues(result);

    expect(ledger.openingBalanceCents).toBe(-5_000);
    // payable = 100000 - 20000 = 80000; available = 80000 + (-5000) = 75000.
    expect(ledger.payoutCents).toBe(75_000);
    expect(ledger.closingBalanceCents).toBe(0);
  });

  it("seeds opening at 0 when the previous statement is legacy (ledgerVersion null)", async () => {
    const tx = fakeTx({
      queryRaw: [{
        id: "stmt_previous",
        status: "Finalized",
        periodStart: new Date("2026-06-22T00:00:00.000Z"),
        ledgerVersion: null,
        openingBalanceCents: 0,
        closingBalanceCents: 12_345, // legacy rows never carried a real ledger balance
        periodEnd: new Date("2026-06-28T23:59:59.000Z"),
      }],
    });

    const result = await prepareFinalizeLedger(tx, CURRENT);
    const ledger = expectLedgerValues(result);

    expect(ledger.openingBalanceCents).toBe(0);
    expect(ledger.payoutCents).toBe(80_000);
  });

  it("seeds opening at 0 when there is no previous Finalized/Paid statement at all", async () => {
    const tx = fakeTx({ queryRaw: [] });

    const result = await prepareFinalizeLedger(tx, CURRENT);
    const ledger = expectLedgerValues(result);

    expect(ledger.openingBalanceCents).toBe(0);
  });

  it("rejects out-of-order finalize with the later statement blocker", async () => {
    const tx = fakeTx({
      queryRaw: [{
        id: "stmt_later",
        status: "Finalized",
        periodStart: new Date("2026-07-13T00:00:00.000Z"),
        ledgerVersion: 1,
        openingBalanceCents: 5_000,
        closingBalanceCents: 0,
        // previous period ends AFTER (>=) the current period starts — out of order.
        periodEnd: new Date("2026-07-20T23:59:59.000Z"),
      }],
    });

    const result = await prepareFinalizeLedger(tx, CURRENT);

    expect(result).toEqual({
      orderBlocker: {
        id: "stmt_later",
        status: "Finalized",
        periodStart: new Date("2026-07-13T00:00:00.000Z"),
        periodEnd: new Date("2026-07-20T23:59:59.000Z"),
      },
    });
  });

  it("rejects out-of-order finalize on an exact boundary with the blocker", async () => {
    const tx = fakeTx({
      queryRaw: [{
        id: "stmt_boundary",
        status: "Paid",
        periodStart: new Date("2026-07-01T00:00:00.000Z"),
        ledgerVersion: 1,
        openingBalanceCents: 0,
        closingBalanceCents: 0,
        periodEnd: CURRENT.periodStart,
      }],
    });

    const result = await prepareFinalizeLedger(tx, CURRENT);

    expect(result).toMatchObject({ orderBlocker: { id: "stmt_boundary", status: "Paid" } });
  });

  it("safely inserts before an immutable zero-balance ledger chain", async () => {
    const later = {
      id: "stmt_later_paid",
      status: "Paid",
      periodStart: new Date("2026-07-13T00:00:00.000Z"),
      periodEnd: new Date("2026-07-19T23:59:59.999Z"),
      ledgerVersion: 1,
      openingBalanceCents: 0,
      closingBalanceCents: 0,
    };
    const tx = fakeTx({ queryRaw: [later] });

    const result = expectLedgerValues(await prepareFinalizeLedger(tx, CURRENT));

    expect(result).toMatchObject({
      openingBalanceCents: 0,
      payoutCents: 80_000,
      closingBalanceCents: 0,
      insertedBefore: {
        id: "stmt_later_paid",
        status: "Paid",
      },
    });
  });

  it("blocks insertion when the new statement would carry debt into paid history", async () => {
    const tx = fakeTx({
      queryRaw: [{
        id: "stmt_later_paid",
        status: "Paid",
        periodStart: new Date("2026-07-13T00:00:00.000Z"),
        periodEnd: new Date("2026-07-19T23:59:59.999Z"),
        ledgerVersion: 1,
        openingBalanceCents: 0,
        closingBalanceCents: 0,
      }],
    });
    const debt = { ...CURRENT, lines: [{ kind: "deduction", amountCents: 90_000 }] };

    await expect(prepareFinalizeLedger(tx, debt)).resolves.toMatchObject({
      orderBlocker: { id: "stmt_later_paid" },
    });
  });

  it("blocks insertion before any non-zero downstream balance snapshot", async () => {
    const tx = fakeTx({
      queryRaw: [{
        id: "stmt_later_paid",
        status: "Paid",
        periodStart: new Date("2026-07-13T00:00:00.000Z"),
        periodEnd: new Date("2026-07-19T23:59:59.999Z"),
        ledgerVersion: 1,
        openingBalanceCents: -500,
        closingBalanceCents: 0,
      }],
    });

    await expect(prepareFinalizeLedger(tx, CURRENT)).resolves.toMatchObject({
      orderBlocker: { id: "stmt_later_paid" },
    });
  });

  it("only ever seeds from Finalized/Paid statements — the SQL status filter excludes Voided/Draft", async () => {
    // The status IN ('Finalized','Paid') filter lives in the query text itself;
    // this pins the CONTRACT (the query the mock stands in for) so a future edit
    // that widens the filter to include Voided is caught by a diff, not silently.
    const tx = fakeTx({ queryRaw: [] });
    await prepareFinalizeLedger(tx, CURRENT);

    const sql = String((tx.$queryRaw as ReturnType<typeof vi.fn>).mock.calls[0][0]);
    expect(sql).toContain("status IN ('Finalized', 'Paid')");
  });
});

describe("hasLaterLedgerDependency", () => {
  const dep = {
    id: "stmt_current",
    orgId: "org1",
    driverId: "drv_1",
    periodEnd: new Date("2026-07-12T23:59:59.000Z"),
  };

  it("returns true when a later ledgerVersion:1 Finalized/Paid statement exists", async () => {
    const tx = fakeTx({ settlementFindFirst: { id: "stmt_later" } });

    const result = await hasLaterLedgerDependency(tx, dep);

    expect(result).toBe(true);
    expect(tx.settlement.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          orgId: "org1",
          driverId: "drv_1",
          id: { not: "stmt_current" },
          ledgerVersion: 1,
          status: { in: ["Finalized", "Paid"] },
          periodEnd: { gt: dep.periodEnd },
        }),
      })
    );
  });

  it("returns false when no later ledger-dependent statement exists", async () => {
    const tx = fakeTx({ settlementFindFirst: null });

    const result = await hasLaterLedgerDependency(tx, dep);

    expect(result).toBe(false);
  });
});
