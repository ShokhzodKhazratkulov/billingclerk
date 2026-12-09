import { beforeEach, describe, expect, it, vi } from "vitest";

const markPaidTx = vi.fn();
const logAction = vi.fn();

vi.mock("@/lib/financials/mark-paid", async () => {
  const actual = await vi.importActual<typeof import("@/lib/financials/mark-paid")>(
    "@/lib/financials/mark-paid"
  );
  return {
    ...actual,
    markPaidTx: (...args: unknown[]) => markPaidTx(...args),
  };
});
vi.mock("@/lib/audit", () => ({
  logAction: (...args: unknown[]) => logAction(...args),
}));

import { MarkPaidError } from "@/lib/financials/mark-paid";
import {
  executeMobileMarkPaid,
  mobileMarkPaidSchema,
} from "./finance-mutations";
import type { MobileContext } from "./context";

const accountant = {
  userId: "user-1",
  email: "money@example.com",
  orgId: "org-1",
  role: "accountant",
  driverId: null,
} as unknown as MobileContext;

const NOW = new Date("2026-07-30T12:00:00.000Z");

/** A minimal transaction double. `findFirst` results are queued per-model so a
 *  test can script the replay lookup and the load read independently. */
function makeTx(overrides: {
  replay?: unknown;
  load?: unknown;
  lockedRows?: Array<{ id: string }>;
}) {
  const created: unknown[] = [];
  return {
    created,
    tx: {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn().mockResolvedValue(overrides.lockedRows ?? [{ id: "load-1" }]),
      mobileFinanceCommand: {
        findFirst: vi.fn().mockResolvedValue(overrides.replay ?? null),
        create: vi.fn().mockImplementation((args: { data: unknown }) => {
          created.push(args.data);
          return Promise.resolve(args.data);
        }),
      },
      load: {
        findFirst: vi.fn().mockResolvedValue(overrides.load ?? null),
      },
    },
  };
}

const billedLoad = {
  id: "load-1",
  loadNumber: "L-1001",
  paymentMethod: "BILL",
  financials: { id: "fin-1", invoiceNumber: "INV-1", invoiceStatus: "Sent" },
};

const validInput = {
  requestId: "req-abcdefgh",
  amountCents: 150_000,
};

beforeEach(() => {
  vi.clearAllMocks();
  markPaidTx.mockResolvedValue({
    before: {
      invoiceStatus: "Sent",
      paidAmountCents: null,
      paidDate: null,
      paymentReference: null,
    },
    after: {
      invoiceStatus: "Paid",
      paidAmountCents: 150_000,
      paidDate: NOW,
      paymentReference: null,
    },
  });
});

describe("mobileMarkPaidSchema", () => {
  it("refuses a non-integer amount so fractional cents can never be booked", () => {
    const parsed = mobileMarkPaidSchema.safeParse({
      ...validInput,
      amountCents: 1500.5,
    });
    expect(parsed.success).toBe(false);
  });

  it("refuses a negative amount", () => {
    const parsed = mobileMarkPaidSchema.safeParse({
      ...validInput,
      amountCents: -1,
    });
    expect(parsed.success).toBe(false);
  });

  it("refuses a missing amount rather than defaulting to the gross", () => {
    const parsed = mobileMarkPaidSchema.safeParse({ requestId: "req-abcdefgh" });
    expect(parsed.success).toBe(false);
  });

  it("accepts a measured zero — a real short-pay outcome, not an absence", () => {
    const parsed = mobileMarkPaidSchema.safeParse({ ...validInput, amountCents: 0 });
    expect(parsed.success).toBe(true);
  });
});

describe("executeMobileMarkPaid", () => {
  it("refuses a role without money.manage before touching the database", async () => {
    const { tx } = makeTx({});
    const result = await executeMobileMarkPaid(
      { ...accountant, role: "dispatcher" } as MobileContext,
      "load-1",
      validInput,
      {},
      tx as never,
      NOW
    );

    expect(result).toEqual({ ok: false, reason: "forbidden" });
    expect(markPaidTx).not.toHaveBeenCalled();
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it("refuses a driver even though they authenticate fine", async () => {
    const { tx } = makeTx({ load: billedLoad });
    const result = await executeMobileMarkPaid(
      { ...accountant, role: "driver", driverId: "driver-1" } as MobileContext,
      "load-1",
      validInput,
      {},
      tx as never,
      NOW
    );

    expect(result).toEqual({ ok: false, reason: "forbidden" });
    expect(markPaidTx).not.toHaveBeenCalled();
  });

  it("books a payment through the shared markPaidTx helper", async () => {
    const { tx, created } = makeTx({ load: billedLoad });
    const result = await executeMobileMarkPaid(
      accountant,
      "load-1",
      validInput,
      {},
      tx as never,
      NOW
    );

    expect(result.ok).toBe(true);
    expect(markPaidTx).toHaveBeenCalledTimes(1);
    const [, orgId, args] = markPaidTx.mock.calls[0];
    expect(orgId).toBe("org-1");
    expect(args).toMatchObject({ financialsId: "fin-1", amountCents: 150_000 });
    // The command is recorded so a retry replays instead of double-booking.
    expect(created).toHaveLength(1);
    expect(logAction).toHaveBeenCalledTimes(1);
  });

  it("REPLAYS an identical retry without booking the payment twice", async () => {
    const recorded = {
      loadId: "load-1",
      command: "mark-paid",
      amountCents: 150_000,
      resultJson: JSON.stringify({
        loadId: "load-1",
        loadNumber: "L-1001",
        state: "Paid",
        paidCents: 150_000,
        paidDay: "2026-07-30",
        paymentReference: null,
      }),
    };
    const { tx } = makeTx({ replay: recorded, load: billedLoad });

    const result = await executeMobileMarkPaid(
      accountant,
      "load-1",
      validInput,
      {},
      tx as never,
      NOW
    );

    expect(result).toMatchObject({ ok: true, replayed: true });
    // The whole point: the money write never runs a second time.
    expect(markPaidTx).not.toHaveBeenCalled();
    expect(tx.mobileFinanceCommand.create).not.toHaveBeenCalled();
  });

  it("rejects a requestId reused for a DIFFERENT amount", async () => {
    const { tx } = makeTx({
      replay: {
        loadId: "load-1",
        command: "mark-paid",
        amountCents: 999,
        resultJson: "{}",
      },
      load: billedLoad,
    });

    const result = await executeMobileMarkPaid(
      accountant,
      "load-1",
      validInput,
      {},
      tx as never,
      NOW
    );

    expect(result).toEqual({ ok: false, reason: "idempotency_collision" });
    expect(markPaidTx).not.toHaveBeenCalled();
  });

  it("rejects a requestId reused against a different load", async () => {
    const { tx } = makeTx({
      replay: {
        loadId: "load-OTHER",
        command: "mark-paid",
        amountCents: 150_000,
        resultJson: "{}",
      },
      load: billedLoad,
    });

    const result = await executeMobileMarkPaid(
      accountant,
      "load-1",
      validInput,
      {},
      tx as never,
      NOW
    );

    expect(result).toEqual({ ok: false, reason: "idempotency_collision" });
    expect(markPaidTx).not.toHaveBeenCalled();
  });

  it("refuses a COD load — cash at delivery is not a receivable", async () => {
    const { tx } = makeTx({
      load: { ...billedLoad, paymentMethod: "COD" },
    });

    const result = await executeMobileMarkPaid(
      accountant,
      "load-1",
      validInput,
      {},
      tx as never,
      NOW
    );

    expect(result).toEqual({ ok: false, reason: "ineligible", detail: "cod" });
    expect(markPaidTx).not.toHaveBeenCalled();
  });

  it("refuses an unbilled load — nothing to collect against yet", async () => {
    const { tx } = makeTx({
      load: {
        ...billedLoad,
        financials: { id: "fin-1", invoiceNumber: null, invoiceStatus: "Pending" },
      },
    });

    const result = await executeMobileMarkPaid(
      accountant,
      "load-1",
      validInput,
      {},
      tx as never,
      NOW
    );

    expect(result).toEqual({ ok: false, reason: "ineligible", detail: "unbilled" });
    expect(markPaidTx).not.toHaveBeenCalled();
  });

  it("refuses an already-paid load", async () => {
    const { tx } = makeTx({
      load: {
        ...billedLoad,
        financials: { id: "fin-1", invoiceNumber: "INV-1", invoiceStatus: "Paid" },
      },
    });

    const result = await executeMobileMarkPaid(
      accountant,
      "load-1",
      validInput,
      {},
      tx as never,
      NOW
    );

    expect(result).toEqual({ ok: false, reason: "ineligible", detail: "paid" });
    expect(markPaidTx).not.toHaveBeenCalled();
  });

  it("returns not_found when the load is missing from this org", async () => {
    const { tx } = makeTx({ load: null, lockedRows: [] });

    const result = await executeMobileMarkPaid(
      accountant,
      "load-1",
      validInput,
      {},
      tx as never,
      NOW
    );

    expect(result).toEqual({ ok: false, reason: "not_found" });
    expect(markPaidTx).not.toHaveBeenCalled();
  });

  it("maps a typed MarkPaidError to an actionable result, never a throw", async () => {
    markPaidTx.mockRejectedValue(
      new MarkPaidError("amount_required", "measured amount required")
    );
    const { tx } = makeTx({ load: billedLoad });

    const result = await executeMobileMarkPaid(
      accountant,
      "load-1",
      validInput,
      {},
      tx as never,
      NOW
    );

    expect(result).toEqual({ ok: false, reason: "amount_required" });
    // A refusal must not leave a command row claiming the payment happened.
    expect(tx.mobileFinanceCommand.create).not.toHaveBeenCalled();
  });

  it("reports the STORED paid values, not the requested ones", async () => {
    // append-once: the row already had a paidDate, so the server keeps it.
    const stored = new Date("2026-07-01T00:00:00.000Z");
    markPaidTx.mockResolvedValue({
      before: {
        invoiceStatus: "Sent",
        paidAmountCents: null,
        paidDate: stored,
        paymentReference: "ORIGINAL-REF",
      },
      after: {
        invoiceStatus: "Paid",
        paidAmountCents: 150_000,
        paidDate: stored,
        paymentReference: "ORIGINAL-REF",
      },
    });
    const { tx } = makeTx({ load: billedLoad });

    const result = await executeMobileMarkPaid(
      accountant,
      "load-1",
      { ...validInput, paidOn: "2026-07-30", paymentReference: "NEW-REF" },
      {},
      tx as never,
      NOW
    );

    expect(result).toMatchObject({
      ok: true,
      result: { paidDay: "2026-07-01", paymentReference: "ORIGINAL-REF" },
    });
  });

  it("passes a day-grain paidOn through as UTC midnight", async () => {
    const { tx } = makeTx({ load: billedLoad });

    await executeMobileMarkPaid(
      accountant,
      "load-1",
      { ...validInput, paidOn: "2026-07-15" },
      {},
      tx as never,
      NOW
    );

    const [, , args] = markPaidTx.mock.calls[0];
    expect((args.paidDate as Date).toISOString()).toBe("2026-07-15T00:00:00.000Z");
  });
});
