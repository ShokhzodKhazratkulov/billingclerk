import { beforeEach, describe, expect, it, vi } from "vitest";
import { addDaysUTC, toDayStringUTC } from "@/lib/date-utils";

const logAction = vi.fn();
vi.mock("@/lib/audit", () => ({
  logAction: (...args: unknown[]) => logAction(...args),
}));

import {
  decideDriverExpense,
  mobileExpenseSubmitSchema,
  readDriverExpenses,
  submitDriverExpense,
} from "./expense-server";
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

function expenseRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "exp-1",
    driverId: "driver-1",
    loadId: null,
    category: "fuel",
    amountCents: 5_000,
    incurredOn: new Date("2026-07-28T00:00:00.000Z"),
    note: null,
    receiptKey: null,
    status: "Submitted",
    submittedByUserId: "user-driver",
    submittedAt: NOW,
    decidedAt: null,
    decisionNote: null,
    driver: { name: "Test Driver" },
    load: null,
    ...overrides,
  };
}

function makeTx(opts: {
  replay?: unknown;
  existing?: unknown;
  locked?: Array<{ id: string }>;
  load?: unknown;
  many?: unknown[];
  updated?: unknown;
}) {
  return {
    $executeRaw: vi.fn().mockResolvedValue(1),
    $queryRaw: vi.fn().mockResolvedValue(opts.locked ?? [{ id: "exp-1" }]),
    driverExpense: {
      findFirst: vi
        .fn()
        .mockResolvedValueOnce(opts.replay ?? opts.existing ?? null)
        .mockResolvedValue(opts.existing ?? null),
      findMany: vi.fn().mockResolvedValue(opts.many ?? []),
      create: vi.fn().mockResolvedValue(opts.updated ?? expenseRow()),
      update: vi.fn().mockResolvedValue(opts.updated ?? expenseRow()),
    },
    load: { findFirst: vi.fn().mockResolvedValue(opts.load ?? null) },
  };
}

beforeEach(() => vi.clearAllMocks());

describe("mobileExpenseSubmitSchema", () => {
  // Derived from the real clock so the fixture cannot age past the schema's
  // two-year floor and start failing on its own.
  const todayDay = toDayStringUTC(new Date());
  const base = {
    requestId: "req-abcdefgh",
    category: "fuel",
    amountCents: 5_000,
    incurredOn: todayDay,
  };

  it("refuses a zero-dollar claim", () => {
    expect(mobileExpenseSubmitSchema.safeParse({ ...base, amountCents: 0 }).success).toBe(
      false
    );
  });

  it("refuses a negative claim", () => {
    expect(mobileExpenseSubmitSchema.safeParse({ ...base, amountCents: -5 }).success).toBe(
      false
    );
  });

  it("refuses fractional cents", () => {
    expect(
      mobileExpenseSubmitSchema.safeParse({ ...base, amountCents: 50.5 }).success
    ).toBe(false);
  });

  it("refuses an unknown category", () => {
    expect(
      mobileExpenseSubmitSchema.safeParse({ ...base, category: "bribe" }).success
    ).toBe(false);
  });

  it("refuses a non-day-grain date", () => {
    expect(
      mobileExpenseSubmitSchema.safeParse({ ...base, incurredOn: "2026-07-28T10:00:00Z" })
        .success
    ).toBe(false);
  });

  it("accepts today", () => {
    expect(mobileExpenseSubmitSchema.safeParse(base).success).toBe(true);
  });

  it("refuses a day that passes the regex but is not a real calendar day", () => {
    // Date.UTC would roll this into March 3rd; money must not book on a date
    // nobody wrote.
    expect(
      mobileExpenseSubmitSchema.safeParse({ ...base, incurredOn: "2026-02-31" })
        .success
    ).toBe(false);
  });

  it("refuses a future day beyond clock-skew tolerance", () => {
    const future = toDayStringUTC(addDaysUTC(new Date(), 3));
    expect(
      mobileExpenseSubmitSchema.safeParse({ ...base, incurredOn: future }).success
    ).toBe(false);
  });

  it("tolerates one day of phone-clock skew", () => {
    const tomorrow = toDayStringUTC(addDaysUTC(new Date(), 1));
    expect(
      mobileExpenseSubmitSchema.safeParse({ ...base, incurredOn: tomorrow })
        .success
    ).toBe(true);
  });

  it("refuses a day more than two years old", () => {
    const ancient = toDayStringUTC(addDaysUTC(new Date(), -731));
    expect(
      mobileExpenseSubmitSchema.safeParse({ ...base, incurredOn: ancient })
        .success
    ).toBe(false);
    expect(
      mobileExpenseSubmitSchema.safeParse({ ...base, incurredOn: "1970-01-01" })
        .success
    ).toBe(false);
  });

  it("accepts a day exactly on the two-year floor", () => {
    const floor = toDayStringUTC(addDaysUTC(new Date(), -730));
    expect(
      mobileExpenseSubmitSchema.safeParse({ ...base, incurredOn: floor })
        .success
    ).toBe(true);
  });

  it("caps the note at the same length the client pins", () => {
    // MAX_EXPENSE_NOTE = 500 on the mobile side; paired-literal pattern.
    expect(
      mobileExpenseSubmitSchema.safeParse({ ...base, note: "x".repeat(500) })
        .success
    ).toBe(true);
    expect(
      mobileExpenseSubmitSchema.safeParse({ ...base, note: "x".repeat(501) })
        .success
    ).toBe(false);
  });

  it("caps the claim at the same ceiling the client pins", () => {
    // The mobile form's MAX_EXPENSE_CENTS pins 1_000_000_00 on its side;
    // together the two tests catch either literal drifting alone.
    expect(
      mobileExpenseSubmitSchema.safeParse({ ...base, amountCents: 1_000_000_00 })
        .success
    ).toBe(true);
    expect(
      mobileExpenseSubmitSchema.safeParse({
        ...base,
        amountCents: 1_000_000_01,
      }).success
    ).toBe(false);
  });
});

describe("submitDriverExpense", () => {
  const input = {
    requestId: "req-abcdefgh",
    category: "fuel" as const,
    amountCents: 5_000,
    incurredOn: "2026-07-28",
  };

  it("refuses an account with no linked driver profile", async () => {
    const tx = makeTx({});
    const result = await submitDriverExpense(
      { ...driver, driverId: null } as MobileContext,
      input,
      {},
      tx as never
    );

    expect(result).toEqual({ ok: false, reason: "no_driver_profile" });
    expect(tx.driverExpense.create).not.toHaveBeenCalled();
  });

  it("stores the incurred day at UTC midnight so it cannot drift backwards", async () => {
    const tx = makeTx({});
    await submitDriverExpense(driver, input, {}, tx as never);

    const data = tx.driverExpense.create.mock.calls[0][0].data;
    expect((data.incurredOn as Date).toISOString()).toBe("2026-07-28T00:00:00.000Z");
    expect(data.status).toBe("Submitted");
    expect(data.submittedByUserId).toBe("user-driver");
  });

  it("refuses to attach a load that is not assigned to this driver", async () => {
    const tx = makeTx({ load: null });
    const result = await submitDriverExpense(
      driver,
      { ...input, loadId: "load-other" },
      {},
      tx as never
    );

    expect(result).toEqual({ ok: false, reason: "load_not_found" });
    expect(tx.driverExpense.create).not.toHaveBeenCalled();
    // Scoped by driverId, so another driver's load can never be pinned.
    expect(tx.load.findFirst.mock.calls[0][0].where).toMatchObject({
      driverId: "driver-1",
    });
  });

  it("REPLAYS an identical retry instead of creating a second claim", async () => {
    const tx = makeTx({ replay: expenseRow() });
    const result = await submitDriverExpense(driver, input, {}, tx as never);

    expect(result).toMatchObject({ ok: true, replayed: true });
    expect(tx.driverExpense.create).not.toHaveBeenCalled();
  });

  it("rejects a replay whose category, day, load, or note changed", async () => {
    // Amount-only comparison silently discarded a corrected draft: a driver
    // who timed out, fixed the date or category, and resubmitted under the
    // preserved requestId got "Submitted" while the correction was dropped.
    for (const overrides of [
      { category: "toll" },
      { incurredOn: new Date("2026-07-27T00:00:00.000Z") },
      { loadId: "load-1", load: { loadNumber: "L-1" } },
      { note: "left at the gate" },
    ]) {
      const tx = makeTx({ replay: expenseRow(overrides) });
      const result = await submitDriverExpense(driver, input, {}, tx as never);
      expect(result).toEqual({ ok: false, reason: "idempotency_collision" });
      expect(tx.driverExpense.create).not.toHaveBeenCalled();
    }
  });

  it("rejects a requestId reused for a different amount", async () => {
    const tx = makeTx({ replay: expenseRow({ amountCents: 999 }) });
    const result = await submitDriverExpense(driver, input, {}, tx as never);

    expect(result).toEqual({ ok: false, reason: "idempotency_collision" });
    expect(tx.driverExpense.create).not.toHaveBeenCalled();
  });

  it("never exposes the receipt storage key to the client", async () => {
    const tx = makeTx({ updated: expenseRow({ receiptKey: "documents/org-1/secret" }) });
    const result = await submitDriverExpense(driver, input, {}, tx as never);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.expense.hasReceipt).toBe(true);
      expect(JSON.stringify(result.expense)).not.toContain("documents/org-1/secret");
    }
  });
});

describe("decideDriverExpense", () => {
  const decision = { decision: "Approved" as const };

  it("REFUSES a decision from the account that submitted the claim", async () => {
    // The office actor filed this one themselves.
    const tx = makeTx({
      existing: {
        id: "exp-1",
        status: "Submitted",
        submittedByUserId: "user-money",
        amountCents: 5_000,
      },
    });

    const result = await decideDriverExpense(
      accountant,
      "exp-1",
      decision,
      {},
      tx as never,
      NOW
    );

    expect(result).toEqual({ ok: false, reason: "self_approval" });
    expect(tx.driverExpense.update).not.toHaveBeenCalled();
  });

  it("approves a claim submitted by someone else", async () => {
    const tx = makeTx({
      existing: {
        id: "exp-1",
        status: "Submitted",
        submittedByUserId: "user-driver",
        amountCents: 5_000,
      },
      updated: expenseRow({ status: "Approved", decidedAt: NOW }),
    });

    const result = await decideDriverExpense(
      accountant,
      "exp-1",
      decision,
      {},
      tx as never,
      NOW
    );

    expect(result.ok).toBe(true);
    const data = tx.driverExpense.update.mock.calls[0][0].data;
    expect(data).toMatchObject({ status: "Approved", decidedByUserId: "user-money" });
    expect(logAction).toHaveBeenCalledTimes(1);
  });

  it("refuses to re-decide an already-decided claim", async () => {
    const tx = makeTx({
      existing: {
        id: "exp-1",
        status: "Approved",
        submittedByUserId: "user-driver",
        amountCents: 5_000,
      },
    });

    const result = await decideDriverExpense(
      accountant,
      "exp-1",
      decision,
      {},
      tx as never,
      NOW
    );

    expect(result).toEqual({
      ok: false,
      reason: "already_decided",
      status: "Approved",
    });
    expect(tx.driverExpense.update).not.toHaveBeenCalled();
  });

  it("locks the row before reading it, so two approvers cannot both win", async () => {
    const tx = makeTx({
      existing: {
        id: "exp-1",
        status: "Submitted",
        submittedByUserId: "user-driver",
        amountCents: 5_000,
      },
    });

    await decideDriverExpense(accountant, "exp-1", decision, {}, tx as never, NOW);

    expect(tx.$queryRaw).toHaveBeenCalled();
  });

  it("returns not_found when the row is outside this org", async () => {
    const tx = makeTx({ locked: [] });
    const result = await decideDriverExpense(
      accountant,
      "exp-1",
      decision,
      {},
      tx as never,
      NOW
    );

    expect(result).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("readDriverExpenses", () => {
  it("scopes a driver to their OWN claims", async () => {
    const tx = makeTx({ many: [] });
    await readDriverExpenses(driver, { canApprove: false }, tx as never);

    expect(tx.driverExpense.findMany.mock.calls[0][0].where).toEqual({
      orgId: "org-1",
      driverId: "driver-1",
    });
  });

  it("never falls back to org-wide when a driver has no profile", async () => {
    const tx = makeTx({ many: [] });
    await readDriverExpenses(
      { ...driver, driverId: null } as MobileContext,
      { canApprove: false },
      tx as never
    );

    // A null driverId must not widen the scope to the whole org.
    expect(tx.driverExpense.findMany.mock.calls[0][0].where).toEqual({
      orgId: "org-1",
      driverId: "__none__",
    });
  });

  it("lets an approver see the whole org", async () => {
    const tx = makeTx({ many: [] });
    await readDriverExpenses(accountant, { canApprove: true }, tx as never);

    expect(tx.driverExpense.findMany.mock.calls[0][0].where).toEqual({
      orgId: "org-1",
    });
  });

  it("reports truncation instead of presenting a window as the whole book", async () => {
    const many = Array.from({ length: 201 }, (_, i) =>
      expenseRow({ id: `exp-${i}` })
    );
    const tx = makeTx({ many });

    const { expenses, summary } = await readDriverExpenses(
      accountant,
      { canApprove: true },
      tx as never
    );

    expect(expenses).toHaveLength(200);
    expect(summary.truncated).toBe(true);
  });

  it("totals only the statuses each figure claims to count", async () => {
    const tx = makeTx({
      many: [
        expenseRow({ id: "a", status: "Submitted", amountCents: 1_000 }),
        expenseRow({ id: "b", status: "Approved", amountCents: 2_000 }),
        expenseRow({ id: "c", status: "Rejected", amountCents: 4_000 }),
      ],
    });

    const { summary } = await readDriverExpenses(
      accountant,
      { canApprove: true },
      tx as never
    );

    expect(summary).toMatchObject({
      submittedCount: 1,
      submittedCents: 1_000,
      approvedCents: 2_000,
      truncated: false,
    });
  });

  it("marks a claim undecidable by its own submitter", async () => {
    const tx = makeTx({
      many: [expenseRow({ submittedByUserId: "user-money" })],
    });

    const { expenses } = await readDriverExpenses(
      accountant,
      { canApprove: true },
      tx as never
    );

    expect(expenses[0].canDecide).toBe(false);
  });
});
