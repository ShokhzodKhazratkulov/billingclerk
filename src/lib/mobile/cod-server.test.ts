import { beforeEach, describe, expect, it, vi } from "vitest";

const logAction = vi.fn();
vi.mock("@/lib/audit", () => ({
  logAction: (...args: unknown[]) => logAction(...args),
}));

import {
  mobileCodReportSchema,
  readCodPrompt,
  reportCodCollection,
} from "./cod-server";
import type { MobileContext } from "./context";

const driver = {
  userId: "user-driver",
  email: "driver@example.com",
  orgId: "org-1",
  role: "driver",
  driverId: "driver-1",
} as unknown as MobileContext;

const accountant = {
  userId: "user-money",
  email: "money@example.com",
  orgId: "org-1",
  role: "accountant",
  driverId: null,
} as unknown as MobileContext;

const NOW = new Date("2026-07-30T12:00:00.000Z");

/** $1,500 gross / $1,200 driver pay. The COD ceiling is the full customer
 *  payment, so 150_000. */
function codLoad(overrides: Record<string, unknown> = {}) {
  return {
    id: "load-1",
    loadNumber: "L-1001",
    paymentMethod: "COD",
    driverId: "driver-1",
    customer: { name: "Acme" },
    financials: { grossRate: 150_000, driverPay: 120_000, netProfit: 30_000 },
    compensation: null,
    codCollection: null,
    tripLoads: [],
    ...overrides,
  };
}

function collectionRow(overrides: Record<string, unknown> = {}) {
  return {
    loadId: "load-1",
    driverId: "driver-1",
    amountCents: 150_000,
    outcome: "full",
    note: null,
    collectedOn: new Date("2026-07-29T00:00:00.000Z"),
    reportedAt: NOW,
    acknowledgedAt: null,
    requestId: "req-abcdefgh",
    tripId: null,
    stopId: null,
    movementId: null,
    load: { loadNumber: "L-1001" },
    ...overrides,
  };
}

function makeTx(opts: {
  load?: unknown;
  replay?: unknown;
  ledger?: unknown;
  locked?: Array<{ id: string }>;
  movement?: unknown;
}) {
  return {
    $executeRaw: vi.fn().mockResolvedValue(1),
    $queryRaw: vi.fn().mockResolvedValue(opts.locked ?? [{ id: "load-1" }]),
    load: { findFirst: vi.fn().mockResolvedValue(opts.load ?? null) },
    orgConfig: {
      findMany: vi.fn().mockResolvedValue([
        { key: "trips.enabled", value: "true" },
      ]),
    },
    vehicleMovement: {
      findFirst: vi.fn().mockResolvedValue(opts.movement ?? null),
    },
    mobileFinanceCommand: {
      findFirst: vi.fn().mockResolvedValue(opts.ledger ?? null),
      create: vi.fn().mockResolvedValue({ id: "ledger-1" }),
    },
    codCollection: {
      findFirst: vi.fn().mockResolvedValue(opts.replay ?? null),
      create: vi.fn().mockImplementation((a: { data: Record<string, unknown> }) =>
        Promise.resolve(collectionRow({ ...a.data, load: { loadNumber: "L-1001" } }))
      ),
      update: vi.fn().mockImplementation((a: { data: Record<string, unknown> }) =>
        Promise.resolve(collectionRow({ ...a.data, load: { loadNumber: "L-1001" } }))
      ),
    },
  };
}

const validInput = {
  requestId: "req-abcdefgh",
  amountCents: 150_000,
  outcome: "full" as const,
  collectedOn: "2026-07-29",
};

beforeEach(() => vi.clearAllMocks());

describe("mobileCodReportSchema", () => {
  it("ALLOWS a zero amount — collected-nothing is a real outcome", () => {
    const parsed = mobileCodReportSchema.safeParse({
      ...validInput,
      amountCents: 0,
      outcome: "none",
    });
    expect(parsed.success).toBe(true);
  });

  it("refuses negative cash", () => {
    expect(
      mobileCodReportSchema.safeParse({ ...validInput, amountCents: -1 }).success
    ).toBe(false);
  });

  it("refuses fractional cents", () => {
    expect(
      mobileCodReportSchema.safeParse({ ...validInput, amountCents: 100.5 }).success
    ).toBe(false);
  });

  it("refuses an outcome outside the shared vocabulary", () => {
    expect(
      mobileCodReportSchema.safeParse({ ...validInput, outcome: "maybe" }).success
    ).toBe(false);
  });
});

describe("reportCodCollection", () => {
  it("records the driver's attestation on a COD load", async () => {
    const tx = makeTx({ load: codLoad() });
    const result = await reportCodCollection(driver, "load-1", validInput, {}, tx as never, NOW);

    expect(result.ok).toBe(true);
    expect(tx.codCollection.create).toHaveBeenCalledTimes(1);
    const data = tx.codCollection.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      amountCents: 150_000,
      outcome: "full",
      driverId: "driver-1",
      reportedByUserId: "user-driver",
    });
    expect(logAction).toHaveBeenCalledTimes(1);
  });

  it("NEVER writes a settlement line or moves money", async () => {
    const tx = makeTx({ load: codLoad() });
    await reportCodCollection(driver, "load-1", validInput, {}, tx as never, NOW);

    // The tx double exposes no settlementLine/financials writer at all: if this
    // module ever reached for one, the call would throw rather than silently
    // mutate payroll. This is the boundary that makes a phone-sized COD action
    // safe — the authoritative recovery stays the office's Draft edit.
    expect(tx).not.toHaveProperty("settlementLine");
    expect(tx).not.toHaveProperty("financials");
  });

  it("refuses cash above the physical ceiling", async () => {
    const tx = makeTx({ load: codLoad() });
    const result = await reportCodCollection(
      driver,
      "load-1",
      { ...validInput, amountCents: 150_001 },
      {},
      tx as never,
      NOW
    );

    expect(result).toEqual({
      ok: false,
      reason: "exceeds_ceiling",
      ceilingCents: 150_000,
    });
    expect(tx.codCollection.create).not.toHaveBeenCalled();
  });

  it("uses the CONFIRMED allocation for the ceiling on a split load", async () => {
    const tx = makeTx({
      load: codLoad({
        compensation: {
          allocatedGrossCents: 50_000,
          driverPayCents: 40_000,
          netProfitCents: 10_000,
          allocationStatus: "Confirmed",
        },
      }),
    });

    const result = await reportCodCollection(
      driver,
      "load-1",
      { ...validInput, amountCents: 60_000 },
      {},
      tx as never,
      NOW
    );

    // The sibling-split load's own gross, not the full order gross.
    expect(result).toEqual({
      ok: false,
      reason: "exceeds_ceiling",
      ceilingCents: 50_000,
    });
  });

  it("refuses a non-COD load", async () => {
    const tx = makeTx({ load: codLoad({ paymentMethod: "BILL" }) });
    const result = await reportCodCollection(driver, "load-1", validInput, {}, tx as never, NOW);

    expect(result).toEqual({ ok: false, reason: "not_cod" });
    expect(tx.codCollection.create).not.toHaveBeenCalled();
  });

  it("refuses a driver reporting on someone else's load", async () => {
    const tx = makeTx({ load: codLoad({ driverId: "driver-OTHER" }) });
    const result = await reportCodCollection(driver, "load-1", validInput, {}, tx as never, NOW);

    expect(result).toEqual({ ok: false, reason: "not_assigned" });
    expect(tx.codCollection.create).not.toHaveBeenCalled();
  });

  it("lets an office actor record a phoned-in number against the ASSIGNED driver", async () => {
    const tx = makeTx({ load: codLoad({ driverId: "driver-7" }) });
    const result = await reportCodCollection(
      accountant,
      "load-1",
      validInput,
      {},
      tx as never,
      NOW
    );

    expect(result.ok).toBe(true);
    const data = tx.codCollection.create.mock.calls[0][0].data;
    // The row names the driver who collected, and separately who reported it.
    expect(data.driverId).toBe("driver-7");
    expect(data.reportedByUserId).toBe("user-money");
  });

  it('refuses "other" with no explanation', async () => {
    const tx = makeTx({ load: codLoad() });
    const result = await reportCodCollection(
      driver,
      "load-1",
      { ...validInput, outcome: "other", note: "ok" },
      {},
      tx as never,
      NOW
    );

    expect(result).toEqual({ ok: false, reason: "detail_required" });
  });

  it("AMENDS the single row instead of appending a second claim", async () => {
    const tx = makeTx({ load: codLoad({ codCollection: collectionRow() }) });
    const result = await reportCodCollection(
      driver,
      "load-1",
      { ...validInput, requestId: "req-second1", amountCents: 100_000, outcome: "partial" },
      {},
      tx as never,
      NOW
    );

    expect(result.ok).toBe(true);
    expect(tx.codCollection.update).toHaveBeenCalledTimes(1);
    expect(tx.codCollection.create).not.toHaveBeenCalled();
  });

  it("re-opens office review when an acknowledged report is amended", async () => {
    const tx = makeTx({
      load: codLoad({ codCollection: collectionRow({ acknowledgedAt: NOW }) }),
    });
    await reportCodCollection(
      driver,
      "load-1",
      { ...validInput, requestId: "req-second1", amountCents: 90_000, outcome: "partial" },
      {},
      tx as never,
      NOW
    );

    // Stale evidence must not stay marked as reviewed.
    expect(tx.codCollection.update.mock.calls[0][0].data.acknowledgedAt).toBeNull();
  });

  it("REPLAYS an identical retry without writing again", async () => {
    const tx = makeTx({ load: codLoad(), replay: collectionRow() });
    const result = await reportCodCollection(driver, "load-1", validInput, {}, tx as never, NOW);

    expect(result).toMatchObject({ ok: true, replayed: true });
    expect(tx.codCollection.create).not.toHaveBeenCalled();
    expect(tx.codCollection.update).not.toHaveBeenCalled();
  });

  it("rejects a requestId reused for a different amount", async () => {
    const tx = makeTx({
      load: codLoad(),
      replay: collectionRow({ amountCents: 999 }),
    });
    const result = await reportCodCollection(driver, "load-1", validInput, {}, tx as never, NOW);

    expect(result).toEqual({ ok: false, reason: "idempotency_collision" });
  });

  it("stores the collected day at UTC midnight", async () => {
    const tx = makeTx({ load: codLoad() });
    await reportCodCollection(driver, "load-1", validInput, {}, tx as never, NOW);

    const data = tx.codCollection.create.mock.calls[0][0].data;
    expect((data.collectedOn as Date).toISOString()).toBe("2026-07-29T00:00:00.000Z");
  });

});

describe("readCodPrompt", () => {
  it("scopes a driver to their OWN load", async () => {
    const tx = makeTx({ load: codLoad() });
    await readCodPrompt(driver, "load-1", { canReport: true }, tx as never);

    expect(tx.load.findFirst.mock.calls[0][0].where).toMatchObject({
      driverId: "driver-1",
    });
  });

  it("does not widen scope when a driver has no linked profile", async () => {
    const tx = makeTx({ load: null });
    await readCodPrompt(
      { ...driver, driverId: null } as MobileContext,
      "load-1",
      { canReport: true },
      tx as never
    );

    expect(tx.load.findFirst.mock.calls[0][0].where).toMatchObject({
      driverId: "__none__",
    });
  });

  it("reports the ceiling and marks a COD load reportable", async () => {
    const tx = makeTx({ load: codLoad() });
    const result = await readCodPrompt(driver, "load-1", { canReport: true }, tx as never);

    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.prompt.isCod).toBe(true);
    expect(result.prompt.maxCollectibleCents).toBe(150_000);
    expect(result.prompt.canReport).toBe(true);
  });

  it("never marks a non-COD load reportable, even for a permitted actor", async () => {
    const tx = makeTx({ load: codLoad({ paymentMethod: "BILL" }) });
    const result = await readCodPrompt(driver, "load-1", { canReport: true }, tx as never);

    if (result.status !== "ok") throw new Error("expected ok");
    expect(result.prompt.isCod).toBe(false);
    expect(result.prompt.canReport).toBe(false);
    expect(result.prompt.maxCollectibleCents).toBeNull();
  });

  it("surfaces an existing report as day-grain strings", async () => {
    const tx = makeTx({ load: codLoad({ codCollection: collectionRow() }) });
    const result = await readCodPrompt(driver, "load-1", { canReport: true }, tx as never);

    if (result.status !== "ok") throw new Error("expected ok");
    expect(result.prompt.existing).toMatchObject({
      amountCents: 150_000,
      outcome: "full",
      collectedOn: "2026-07-29",
      acknowledged: false,
    });
  });

});

describe("the idempotency ledger", () => {
  /** A recorded ledger row for `validInput`, as the write path would have left it. */
  function ledgerRow(overrides: Record<string, unknown> = {}) {
    return {
      loadId: "load-1",
      command: "cod-report",
      amountCents: 150_000,
      resultJson: JSON.stringify({
        loadId: "load-1",
        loadNumber: "L-1001",
        driverId: "driver-1",
        amountCents: 150_000,
        outcome: "full",
        note: null,
        collectedOn: "2026-07-29",
        reportedAt: NOW.toISOString(),
        acknowledged: false,
        tripScope: null,
      }),
      ...overrides,
    };
  }

  it("records the report in MobileFinanceCommand, in the same transaction", async () => {
    const tx = makeTx({ load: codLoad() });
    await reportCodCollection(driver, "load-1", validInput, {}, tx as never, NOW);
    expect(tx.mobileFinanceCommand.create).toHaveBeenCalledTimes(1);
    const written = tx.mobileFinanceCommand.create.mock.calls[0][0].data;
    expect(written).toMatchObject({
      orgId: "org-1",
      requestId: "req-abcdefgh",
      command: "cod-report",
      loadId: "load-1",
      amountCents: 150_000,
    });
    expect(JSON.parse(written.resultJson as string)).toMatchObject({
      amountCents: 150_000,
      outcome: "full",
      collectedOn: "2026-07-29",
    });
  });

  it("replays from the ledger WITHOUT touching the collection row", async () => {
    const tx = makeTx({ load: codLoad(), ledger: ledgerRow() });
    const result = await reportCodCollection(
      driver,
      "load-1",
      validInput,
      {},
      tx as never,
      NOW
    );
    expect(result).toMatchObject({ ok: true, replayed: true });
    expect(tx.codCollection.update).not.toHaveBeenCalled();
    expect(tx.codCollection.create).not.toHaveBeenCalled();
    expect(tx.mobileFinanceCommand.create).not.toHaveBeenCalled();
    expect(logAction).not.toHaveBeenCalled();
  });

  /**
   * THE DEFECT THIS LEDGER EXISTS FOR.
   *
   * `CodCollection.requestId` is overwritten by an amendment, so before the
   * ledger a late replay of the ORIGINAL key found nothing, fell through, and
   * re-applied the stale amount over the correction. With the ledger, R1 still
   * has a row of its own and is answered from it.
   */
  it("does not let a stale replay clobber an amendment", async () => {
    const tx = makeTx({
      // The row now carries the AMENDED key and amount — R1 is gone from it.
      load: codLoad({
        codCollection: collectionRow({ amountCents: 99_000, requestId: "req-second1" }),
      }),
      ledger: ledgerRow(),
    });
    const result = await reportCodCollection(
      driver,
      "load-1",
      validInput,
      {},
      tx as never,
      NOW
    );
    expect(result).toMatchObject({ ok: true, replayed: true });
    expect((result as { collection: { amountCents: number } }).collection.amountCents).toBe(
      150_000
    );
    // The amendment stands. Nothing was written.
    expect(tx.codCollection.update).not.toHaveBeenCalled();
  });

  it("refuses a key reused for a different LOAD or command", async () => {
    for (const ledger of [
      ledgerRow({ loadId: "load-9" }),
      ledgerRow({ command: "mark-paid" }),
    ]) {
      const tx = makeTx({ load: codLoad(), ledger });
      const result = await reportCodCollection(
        driver,
        "load-1",
        validInput,
        {},
        tx as never,
        NOW
      );
      expect(result).toMatchObject({ ok: false, reason: "idempotency_collision" });
    }
  });

  /**
   * The collision check compares every business field, not just the amount.
   *
   * The old check read `loadId` and `amountCents` only, so a key reused with the
   * same money but a corrected OUTCOME, DAY or NOTE was answered as a replay and
   * the correction silently discarded — the bug `expense-server.ts` had already
   * fixed on its own path.
   */
  it("refuses a key reused with the same money but a different intent", async () => {
    const variations = [
      { ...validInput, outcome: "partial" as const },
      { ...validInput, collectedOn: "2026-07-28" },
      { ...validInput, note: "short by a hundred" },
    ];
    for (const input of variations) {
      const tx = makeTx({ load: codLoad(), ledger: ledgerRow() });
      const result = await reportCodCollection(
        driver,
        "load-1",
        input,
        {},
        tx as never,
        NOW
      );
      expect(result).toMatchObject({ ok: false, reason: "idempotency_collision" });
    }
  });

  it("still absorbs a replay of a report filed BEFORE the ledger existed", async () => {
    // No ledger row; the pre-upgrade key lives only on the collection row.
    const tx = makeTx({ load: codLoad(), replay: collectionRow() });
    const result = await reportCodCollection(
      driver,
      "load-1",
      validInput,
      {},
      tx as never,
      NOW
    );
    expect(result).toMatchObject({ ok: true, replayed: true });
    expect(tx.codCollection.update).not.toHaveBeenCalled();
  });

  it("the ledger outranks the legacy row when both carry the key", async () => {
    const tx = makeTx({
      load: codLoad(),
      ledger: ledgerRow(),
      replay: collectionRow({ amountCents: 99_000 }),
    });
    const result = await reportCodCollection(
      driver,
      "load-1",
      validInput,
      {},
      tx as never,
      NOW
    );
    expect((result as { collection: { amountCents: number } }).collection.amountCents).toBe(
      150_000
    );
  });

});

describe('COP and collection outcome authority', () => {
  const pickupInput = { ...validInput, amountCents: 40000, collectionStage: 'Pickup' as const, expectedDueCents: 40000, paymentInstrument: 'cash' as const, collectedAt: '2026-07-29T11:00:00.000Z' };
  it('requires explicit pickup scope and the due snapshot; old COD clients cannot satisfy COP', async () => {
    const tx = makeTx({ load: codLoad({ paymentMethod: 'COP', collectionAmountCents: 40000 }) });
    expect(await reportCodCollection(driver, 'load-1', { ...validInput, amountCents: 40000 }, {}, tx as never)).toEqual({ ok: false, reason: 'scope_conflict' });
    expect(await reportCodCollection(driver, 'load-1', { ...pickupInput, expectedDueCents: 39999 }, {}, tx as never)).toEqual({ ok: false, reason: 'due_changed', dueCents: 40000 });
    const result = await reportCodCollection(driver, 'load-1', pickupInput, {}, tx as never);
    expect(result.ok).toBe(true);
    expect(tx.codCollection.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ collectionStage: 'Pickup', collectionDueCents: 40000, amountCents: 40000, paymentInstrument: 'cash', collectedAt: new Date(pickupInput.collectedAt) }) }));
  });
  it('keeps unknown pickup due unknown and never writes a zero report for it', async () => {
    const tx = makeTx({ load: codLoad({ paymentMethod: 'COP', collectionAmountCents: null }) });
    expect(await reportCodCollection(driver, 'load-1', pickupInput, {}, tx as never)).toEqual({ ok: false, reason: 'amount_unknown' });
    expect(tx.codCollection.create).not.toHaveBeenCalled();
  });
  it.each([['full', 20000], ['none', 100], ['office', 100], ['partial', 0], ['partial', 40000]])('refuses dishonest %s amount %s', async (outcome, amountCents) => {
    const tx = makeTx({ load: codLoad({ paymentMethod: 'COP', collectionAmountCents: 40000 }) });
    expect(await reportCodCollection(driver, 'load-1', { ...pickupInput, outcome: outcome as 'full', amountCents: amountCents as number }, {}, tx as never)).toMatchObject({ ok: false, reason: 'outcome_mismatch' });
    expect(tx.codCollection.create).not.toHaveBeenCalled();
  });
  it('accepts noncollection and partial evidence without money/settlement delegates', async () => {
    for (const [outcome, amountCents] of [['none', 0], ['office', 0], ['partial', 20000]] as const) {
      const tx = makeTx({ load: codLoad({ paymentMethod: 'COP', collectionAmountCents: 40000 }) });
      expect(await reportCodCollection(driver, 'load-1', { ...pickupInput, outcome, amountCents }, {}, tx as never)).toMatchObject({ ok: true });
    }
  });
  it('preserves truthful instrument exceptions with an explanation', async () => {
    const tx = makeTx({ load: codLoad({ paymentMethod: 'COP', collectionAmountCents: 40000, collectionInstrument: 'cash' }) });
    expect(await reportCodCollection(driver, 'load-1', { ...pickupInput, paymentInstrument: 'check', note: 'Payer supplied a check; office must review' }, {}, tx as never)).toMatchObject({ ok: true });
  });
  it('amendment clears the exact prior office review', async () => {
    const tx = makeTx({ load: codLoad({ paymentMethod: 'COP', collectionAmountCents: 40000, codCollection: collectionRow({ collectionStage: 'Pickup', acknowledgedAt: NOW, reviewedByUserId: 'reviewer', reviewNote: 'Reviewed' }) }) });
    expect(await reportCodCollection(driver, 'load-1', pickupInput, {}, tx as never)).toMatchObject({ ok: true });
    expect(tx.codCollection.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ acknowledgedAt: null, reviewedByUserId: null, reviewNote: null }) }));
  });
});
