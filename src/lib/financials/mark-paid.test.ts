import { describe, it, expect, vi } from "vitest";

/**
 * markPaidTx — the shared "book a payment" write. Pins the web PUT's contract corners:
 *  - amount REQUIRED (null/NaN/negative → MarkPaidError "amount_required")
 *  - COD billed-unpaid refused ("cod_billed_unpaid"); COD Pending/Paid allowed
 *  - paidDate append-once (stamps only when currently null; preserves a prior date)
 *  - paymentReference fill-only-if-empty (heals empty; never overwrites a real ref)
 *  - correction: an already-Paid row's amount updates; status stays Paid
 *  - the driver split (grossRate/driverPay/netProfit) is NEVER touched
 *  - before/after snapshot for the caller's audit diff
 *
 * Fake Financials store backing the calls markPaidTx makes: the FOR UPDATE row
 * lock, the pre-read, the guarded updateMany, and the post-update read-back.
 *
 * NOTE: this mock cannot exercise the CONCURRENCY contract — a fake store has
 * no transactions and cannot lose an update, so these tests would pass against
 * the unlocked version. The lock and affected-row-count behaviour are pinned by
 * mark-paid-concurrency.test.ts against a real database (D-2026-0804-2).
 */
const { postPayment } = vi.hoisted(() => ({ postPayment: vi.fn() }));
vi.mock("@/lib/payments/post-payment", () => ({ postPayment }));

import {
  markPaidTx as markPaidTxImpl,
  MarkPaidError,
  type MarkPaidArgs,
} from "./mark-paid";

type TestMarkPaidArgs = Omit<MarkPaidArgs, "actorKind" | "postedByEmail" | "requestId">;
const markPaidTx = (tx: never, orgId: string, args: TestMarkPaidArgs) =>
  markPaidTxImpl(tx, orgId, {
    requestId: `mark-paid-test:${args.financialsId}:${args.paymentReference ?? "none"}`,
    actorKind: "user",
    postedByEmail: "owner@example.com",
    ...args,
  });

interface FinRow {
  id: string;
  orgId: string;
  invoiceStatus: string;
  paidAmountCents: number | null;
  paidDate: Date | null;
  paymentReference: string | null;
  grossRate: number;
  driverPay: number;
  netProfit: number;
  paymentMethod: string; // on the joined load
}

function makeTx(rows: FinRow[]) {
  const tx = {
    // The `SELECT ... FOR UPDATE` row lock. A no-op here: an in-memory store has
    // nothing to lock. See the note above.
    $queryRaw: async () => [],
    financials: {
      findFirst: async ({ where }: { where: { id: string; orgId: string } }) => {
        const f = rows.find((r) => r.id === where.id && r.orgId === where.orgId);
        if (!f) return null;
        return {
          id: f.id,
          invoiceStatus: f.invoiceStatus,
          paidAmountCents: f.paidAmountCents,
          paidDate: f.paidDate,
          paymentReference: f.paymentReference,
          load: { paymentMethod: f.paymentMethod },
        };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: string; orgId: string; OR?: unknown };
        data: Record<string, unknown>;
      }) => {
        let count = 0;
        for (const f of rows) {
          if (f.id === where.id && f.orgId === where.orgId) {
            if (typeof data.invoiceStatus === "string") f.invoiceStatus = data.invoiceStatus;
            if ("paidAmountCents" in data) f.paidAmountCents = data.paidAmountCents as number | null;
            if ("paidDate" in data) f.paidDate = data.paidDate as Date;
            if ("paymentReference" in data) f.paymentReference = data.paymentReference as string;
            count++;
          }
        }
        return { count };
      },
    },
  } as never;
  postPayment.mockImplementation(async (_tx: unknown, orgId: string, args: {
    financialsId: string;
    amountCents: number;
    referenceNumber?: string | null;
    receivedDate: Date;
  }) => {
    const current = rows.find((row) => row.id === args.financialsId && row.orgId === orgId);
    if (!current) throw new Error("not found");
    await (tx as unknown as {
      financials: { updateMany(input: { where: { id: string; orgId: string }; data: Record<string, unknown> }): Promise<unknown> };
    }).financials.updateMany({
      where: { id: args.financialsId, orgId },
      data: {
        invoiceStatus: "Paid",
        paidAmountCents: (current.paidAmountCents ?? 0) + args.amountCents,
        ...(current.paidDate === null ? { paidDate: args.receivedDate } : {}),
        ...(
          args.referenceNumber?.trim() &&
          (current.paymentReference === null || current.paymentReference.trim() === "")
            ? { paymentReference: args.referenceNumber.trim() }
            : {}
        ),
      },
    });
    return {
      payment: { id: "pay-1", orgId, financialsId: args.financialsId },
      recompute: {},
      deduplicated: false,
    };
  });
  return tx;
}

const ORG = "org1";
const PAID_DATE = new Date("2026-07-10T00:00:00Z");

function billRow(over: Partial<FinRow> = {}): FinRow {
  return {
    id: "fin1",
    orgId: ORG,
    invoiceStatus: "Sent",
    paidAmountCents: null,
    paidDate: null,
    paymentReference: null,
    grossRate: 100_000,
    driverPay: 20_000,
    netProfit: 80_000,
    paymentMethod: "BILL",
    ...over,
  };
}

describe("markPaidTx — amount discipline (C-5)", () => {
  it("throws amount_required on a null amount", async () => {
    const rows = [billRow()];
    await expect(
      markPaidTx(makeTx(rows), ORG, { financialsId: "fin1", amountCents: null as unknown as number, paidDate: PAID_DATE })
    ).rejects.toMatchObject({ reason: "amount_required" });
    expect(rows[0].invoiceStatus).toBe("Sent"); // nothing written
  });

  it("throws amount_required on a negative amount", async () => {
    await expect(
      markPaidTx(makeTx([billRow()]), ORG, { financialsId: "fin1", amountCents: -1, paidDate: PAID_DATE })
    ).rejects.toBeInstanceOf(MarkPaidError);
  });

  it("throws amount_required on a non-integer amount", async () => {
    await expect(
      markPaidTx(makeTx([billRow()]), ORG, { financialsId: "fin1", amountCents: 100.5, paidDate: PAID_DATE })
    ).rejects.toMatchObject({ reason: "amount_required" });
  });

  it("rejects zero because a ledger row must carry a positive magnitude", async () => {
    const rows = [billRow()];
    await expect(markPaidTx(makeTx(rows), ORG, {
      financialsId: "fin1", amountCents: 0, paidDate: PAID_DATE,
    })).rejects.toMatchObject({ reason: "amount_required" });
    expect(rows[0].invoiceStatus).toBe("Sent");
  });
});

describe("markPaidTx — COD refusal (route.ts :512-520 parity)", () => {
  it("refuses a COD load whose status is billed-unpaid (Sent)", async () => {
    const rows = [billRow({ paymentMethod: "COD", invoiceStatus: "Sent" })];
    await expect(
      markPaidTx(makeTx(rows), ORG, { financialsId: "fin1", amountCents: 100_000, paidDate: PAID_DATE })
    ).rejects.toMatchObject({ reason: "cod_billed_unpaid" });
    expect(rows[0].invoiceStatus).toBe("Sent"); // untouched
  });

  it("refuses COD + Overdue", async () => {
    const rows = [billRow({ paymentMethod: "COD", invoiceStatus: "Overdue" })];
    await expect(
      markPaidTx(makeTx(rows), ORG, { financialsId: "fin1", amountCents: 100_000, paidDate: PAID_DATE })
    ).rejects.toMatchObject({ reason: "cod_billed_unpaid" });
  });

  it("ALLOWS a COD load currently Pending (cash received → Paid)", async () => {
    const rows = [billRow({ paymentMethod: "COD", invoiceStatus: "Pending" })];
    const res = await markPaidTx(makeTx(rows), ORG, { financialsId: "fin1", amountCents: 100_000, paidDate: PAID_DATE });
    expect(res.after.invoiceStatus).toBe("Paid");
    expect(rows[0].invoiceStatus).toBe("Paid");
  });
});

describe("markPaidTx — paidDate append-once", () => {
  it("stamps paidDate when currently null", async () => {
    const rows = [billRow()];
    const res = await markPaidTx(makeTx(rows), ORG, { financialsId: "fin1", amountCents: 100_000, paidDate: PAID_DATE });
    expect(rows[0].paidDate).toEqual(PAID_DATE);
    expect(res.after.paidDate).toEqual(PAID_DATE);
  });

  it("PRESERVES a pre-existing paidDate (does not overwrite)", async () => {
    const prior = new Date("2026-06-01T00:00:00Z");
    const rows = [billRow({ paidDate: prior, invoiceStatus: "Paid", paidAmountCents: 90_000 })];
    const res = await markPaidTx(makeTx(rows), ORG, { financialsId: "fin1", amountCents: 100_000, paidDate: PAID_DATE });
    expect(rows[0].paidDate).toEqual(prior); // unchanged
    expect(res.after.paidDate).toEqual(prior);
  });
});

describe("markPaidTx — paymentReference fill-only-if-empty (precedence)", () => {
  it("writes the reference when currently NULL", async () => {
    const rows = [billRow()];
    const res = await markPaidTx(makeTx(rows), ORG, {
      financialsId: "fin1",
      amountCents: 100_000,
      paidDate: PAID_DATE,
      paymentReference: "PAY-123",
    });
    expect(rows[0].paymentReference).toBe("PAY-123");
    expect(res.after.paymentReference).toBe("PAY-123");
  });

  it("does NOT overwrite an existing reference (real ref wins)", async () => {
    const rows = [billRow({ paymentReference: "REAL-REF" })];
    const res = await markPaidTx(makeTx(rows), ORG, {
      financialsId: "fin1",
      amountCents: 100_000,
      paidDate: PAID_DATE,
      paymentReference: "PAY-123",
    });
    expect(rows[0].paymentReference).toBe("REAL-REF"); // untouched
    expect(res.after.paymentReference).toBe("REAL-REF");
  });

  it("heals an empty-STRING reference", async () => {
    const rows = [billRow({ paymentReference: "" })];
    await markPaidTx(makeTx(rows), ORG, {
      financialsId: "fin1",
      amountCents: 100_000,
      paidDate: PAID_DATE,
      paymentReference: "PAY-123",
    });
    expect(rows[0].paymentReference).toBe("PAY-123");
  });

  it("ignores a blank incoming reference (no write)", async () => {
    const rows = [billRow()];
    await markPaidTx(makeTx(rows), ORG, {
      financialsId: "fin1",
      amountCents: 100_000,
      paidDate: PAID_DATE,
      paymentReference: "   ",
    });
    expect(rows[0].paymentReference).toBeNull();
  });
});

describe("markPaidTx — correction + invariants", () => {
  it("adds a receipt on an already-Paid row rather than replacing ledger history", async () => {
    const rows = [billRow({ invoiceStatus: "Paid", paidAmountCents: 90_000, paidDate: new Date("2026-06-01") })];
    const res = await markPaidTx(makeTx(rows), ORG, { financialsId: "fin1", amountCents: 100_000, paidDate: PAID_DATE });
    expect(rows[0].paidAmountCents).toBe(190_000);
    expect(rows[0].invoiceStatus).toBe("Paid");
    expect(res.before.paidAmountCents).toBe(90_000);
    expect(res.after.paidAmountCents).toBe(190_000);
  });

  it("NEVER touches the driver split", async () => {
    const rows = [billRow()];
    await markPaidTx(makeTx(rows), ORG, { financialsId: "fin1", amountCents: 100_000, paidDate: PAID_DATE });
    expect(rows[0].grossRate).toBe(100_000);
    expect(rows[0].driverPay).toBe(20_000);
    expect(rows[0].netProfit).toBe(80_000);
  });

  it("throws not_found for an id outside the org", async () => {
    await expect(
      markPaidTx(makeTx([billRow()]), "other-org", { financialsId: "fin1", amountCents: 100_000, paidDate: PAID_DATE })
    ).rejects.toMatchObject({ reason: "not_found" });
  });

  it("returns a before/after snapshot of exactly the money fields", async () => {
    const rows = [billRow()];
    const res = await markPaidTx(makeTx(rows), ORG, {
      financialsId: "fin1",
      amountCents: 100_000,
      paidDate: PAID_DATE,
      paymentReference: "PAY-9",
    });
    expect(res.before).toEqual({ invoiceStatus: "Sent", paidAmountCents: null, paidDate: null, paymentReference: null });
    expect(res.after).toEqual({ invoiceStatus: "Paid", paidAmountCents: 100_000, paidDate: PAID_DATE, paymentReference: "PAY-9" });
  });
});
