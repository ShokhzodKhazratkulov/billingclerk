import { describe, expect, it, vi } from "vitest";
import { postPayment, postReversal } from "@/lib/payments/post-payment";

interface FakePayment {
  id: string;
  orgId: string;
  requestId: string;
  financialsId: string;
  amountCents: number;
  feeCents: number | null;
  direction: string;
  method: string;
  referenceNumber: string | null;
  receivedDate: Date;
  shortPayReasonCode: string | null;
  shortPayNotes: string | null;
  actorKind: string;
  remittanceBatchId: string | null;
  paymentEvidenceId: string | null;
  claimId: string | null;
  reversesPaymentId: string | null;
  voidReason: string | null;
  voidedAt: Date | null;
  postedByUserId: string | null;
  postedByEmail: string | null;
}

function fakeLedger(options: {
  invoiceStatus?: string;
  paidAmountCents?: number | null;
  writeOffCents?: number | null;
  paidDate?: Date | null;
  loadStatus?: string;
  paymentMethod?: string;
} = {}) {
  const fin = {
    id: "fin-1",
    orgId: "org-1",
    loadId: "load-1",
    grossRate: 100_00,
    invoiceStatus: options.invoiceStatus ?? "Sent",
    paidAmountCents: options.paidAmountCents ?? null,
    writeOffCents: options.writeOffCents ?? null,
    paidDate: options.paidDate ?? null,
    paymentReference: null as string | null,
    load: {
      status: options.loadStatus ?? "Delivered",
      customerId: "customer-1",
      paymentMethod: options.paymentMethod ?? "BILL",
    },
  };
  const payments: FakePayment[] = [];
  const savepoints: string[] = [];
  let sequence = 0;

  const matches = (row: FakePayment, where: Record<string, unknown>) => {
    for (const [key, wanted] of Object.entries(where)) {
      const actual = row[key as keyof FakePayment];
      if (wanted && typeof wanted === "object" && !(wanted instanceof Date)) {
        if ("not" in wanted && actual === (wanted as { not: unknown }).not) return false;
        if ("in" in wanted && !(wanted as { in: unknown[] }).in.includes(actual)) return false;
      } else if (wanted instanceof Date) {
        if (!(actual instanceof Date) || actual.getTime() !== wanted.getTime()) return false;
      } else if (actual !== wanted) return false;
    }
    return true;
  };

  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: "locked" }]),
    $queryRawUnsafe: vi.fn().mockResolvedValue([{ enabled: true }]),
    $executeRawUnsafe: vi.fn().mockImplementation(async (sql: string) => {
      if (/SAVEPOINT/.test(sql)) savepoints.push(sql);
      return 0;
    }),
    financials: {
      findFirst: vi.fn().mockImplementation(async ({ where }: { where: { id: string; orgId: string } }) =>
        where.id === fin.id && where.orgId === fin.orgId ? fin : null
      ),
      updateMany: vi.fn().mockImplementation(async ({ where, data }: {
        where: { id: string; orgId: string };
        data: Record<string, unknown>;
      }) => {
        if (where.id !== fin.id || where.orgId !== fin.orgId) return { count: 0 };
        Object.assign(fin, data);
        return { count: 1 };
      }),
    },
    invoicePayment: {
      findFirst: vi.fn().mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
        payments.find((row) => matches(row, where)) ?? null
      ),
      create: vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        const row: FakePayment = {
          id: `pay-${++sequence}`,
          orgId: data.orgId as string,
          requestId: data.requestId as string,
          financialsId: data.financialsId as string,
          amountCents: data.amountCents as number,
          feeCents: (data.feeCents as number | null | undefined) ?? null,
          direction: data.direction as string,
          method: data.method as string,
          referenceNumber: (data.referenceNumber as string | null | undefined) ?? null,
          receivedDate: data.receivedDate as Date,
          shortPayReasonCode: (data.shortPayReasonCode as string | null | undefined) ?? null,
          shortPayNotes: (data.shortPayNotes as string | null | undefined) ?? null,
          actorKind: data.actorKind as string,
          remittanceBatchId: (data.remittanceBatchId as string | null | undefined) ?? null,
          paymentEvidenceId: (data.paymentEvidenceId as string | null | undefined) ?? null,
          claimId: (data.claimId as string | null | undefined) ?? null,
          reversesPaymentId: (data.reversesPaymentId as string | null | undefined) ?? null,
          voidReason: (data.voidReason as string | null | undefined) ?? null,
          voidedAt: null,
          postedByUserId: (data.postedByUserId as string | null | undefined) ?? null,
          postedByEmail: (data.postedByEmail as string | null | undefined) ?? null,
        };
        payments.push(row);
        return row;
      }),
      updateMany: vi.fn().mockImplementation(async ({ where, data }: {
        where: Record<string, unknown>;
        data: { voidedAt: Date; voidReason: string };
      }) => {
        const row = payments.find((candidate) => matches(candidate, where));
        if (!row) return { count: 0 };
        row.voidedAt = data.voidedAt;
        row.voidReason = data.voidReason;
        return { count: 1 };
      }),
      aggregate: vi.fn().mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
        const rows = payments.filter((row) => matches(row, where));
        return {
          _count: { id: rows.length },
          _sum: { amountCents: rows.length ? rows.reduce((sum, row) => sum + row.amountCents, 0) : null },
        };
      }),
      count: vi.fn().mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
        payments.filter((row) => matches(row, where)).length
      ),
    },
    remittanceBatch: { findFirst: vi.fn() },
    paymentEvidence: { findFirst: vi.fn() },
    claim: { findFirst: vi.fn() },
  };
  return { tx, fin, payments, savepoints };
}

const receipt = (overrides: Record<string, unknown> = {}) => ({
  requestId: "payment-request-1",
  financialsId: "fin-1",
  amountCents: 100_00,
  direction: "receipt",
  method: "ach",
  referenceNumber: "ACH-1",
  receivedDate: new Date("2026-08-31T00:00:00.000Z"),
  actorKind: "user",
  postedByEmail: "owner@example.com",
  ...overrides,
});

describe("postPayment", () => {
  it("posts a receipt, recomputes from the ledger, and closes the invoice", async () => {
    const state = fakeLedger();
    const result = await postPayment(state.tx as never, "org-1", receipt());

    expect(result.deduplicated).toBe(false);
    expect(state.payments).toHaveLength(1);
    expect(state.fin).toMatchObject({
      paidAmountCents: 100_00,
      writeOffCents: 0,
      invoiceStatus: "Paid",
      paidDate: new Date("2026-08-31T00:00:00.000Z"),
    });
    expect(state.savepoints).toEqual([
      "SAVEPOINT acc1_payment_insert",
      "RELEASE SAVEPOINT acc1_payment_insert",
    ]);
  });

  it("returns the same payment for an exact retry and conflicts on changed facts", async () => {
    const state = fakeLedger();
    const first = await postPayment(state.tx as never, "org-1", receipt());
    const replay = await postPayment(state.tx as never, "org-1", receipt());
    expect(replay).toMatchObject({ deduplicated: true, payment: { id: first.payment.id } });
    expect(state.payments).toHaveLength(1);

    await expect(postPayment(state.tx as never, "org-1", receipt({ method: "wire" })))
      .rejects.toMatchObject({ reason: "duplicate_conflict" });
    await expect(postPayment(state.tx as never, "org-1", receipt({ postedByEmail: "other@example.com" })))
      .rejects.toMatchObject({ reason: "duplicate_conflict" });
  });

  it("records two same-fact receipts when their durable request IDs differ", async () => {
    const state = fakeLedger();
    await postPayment(state.tx as never, "org-1", receipt({
      amountCents: 50_00,
      referenceNumber: null,
    }));
    await postPayment(state.tx as never, "org-1", receipt({
      requestId: "payment-request-2",
      amountCents: 50_00,
      referenceNumber: null,
    }));

    expect(state.payments).toHaveLength(2);
    expect(state.fin.paidAmountCents).toBe(100_00);
  });

  it("bridges a rolling-deploy legacy cache before adding the new receipt", async () => {
    const oldDate = new Date("2026-08-30T00:00:00.000Z");
    const state = fakeLedger({
      invoiceStatus: "Paid",
      paidAmountCents: 40_00,
      paidDate: oldDate,
    });
    await postPayment(state.tx as never, "org-1", receipt({ amountCents: 60_00 }));

    expect(state.payments.map(({ actorKind, amountCents }) => ({ actorKind, amountCents })))
      .toEqual([
        { actorKind: "backfill", amountCents: 40_00 },
        { actorKind: "user", amountCents: 60_00 },
      ]);
    expect(state.fin.paidAmountCents).toBe(100_00);
  });

  it("refuses an unbilled cancelled load before writing money", async () => {
    const state = fakeLedger({ loadStatus: "Cancelled", invoiceStatus: "Pending" });
    await expect(postPayment(state.tx as never, "org-1", receipt()))
      .rejects.toMatchObject({ reason: "invoice_sealed" });
    expect(state.payments).toHaveLength(0);
  });

  it("refuses a COD row in a billed-unpaid state", async () => {
    const state = fakeLedger({ paymentMethod: "COD", invoiceStatus: "Sent" });
    await expect(postPayment(state.tx as never, "org-1", receipt()))
      .rejects.toMatchObject({ reason: "invoice_sealed" });
    expect(state.payments).toHaveLength(0);
  });

  it("fills the legacy payment reference once without replacing it", async () => {
    const state = fakeLedger();
    await postPayment(state.tx as never, "org-1", receipt({ referenceNumber: "ACH-7" }));
    expect(state.fin.paymentReference).toBe("ACH-7");
    await postPayment(state.tx as never, "org-1", receipt({
      requestId: "payment-request-2",
      amountCents: 1,
      referenceNumber: "ACH-8",
      receivedDate: new Date("2026-09-01T00:00:00.000Z"),
    }));
    expect(state.fin.paymentReference).toBe("ACH-7");
  });

  it("does not roll back to a released insert savepoint when recompute refuses", async () => {
    const state = fakeLedger();
    await postPayment(state.tx as never, "org-1", receipt({
      amountCents: 2_147_483_647,
      referenceNumber: "MAX-1",
    }));

    await expect(postPayment(state.tx as never, "org-1", receipt({
      requestId: "payment-request-2",
      amountCents: 2_147_483_647,
      referenceNumber: "MAX-2",
      receivedDate: new Date("2026-09-01T00:00:00.000Z"),
    }))).rejects.toMatchObject({ reason: "cache_overflow" });

    expect(state.savepoints).not.toContain("ROLLBACK TO SAVEPOINT acc1_payment_insert");
  });

  it("refuses missing or mismatched batch, evidence, and claim links before creating a row", async () => {
    const missingBatch = fakeLedger();
    missingBatch.tx.remittanceBatch.findFirst.mockResolvedValue(null);
    await expect(postPayment(
      missingBatch.tx as never,
      "org-1",
      receipt({ remittanceBatchId: "batch-missing" }),
    )).rejects.toMatchObject({ reason: "batch_not_found" });
    expect(missingBatch.payments).toHaveLength(0);

    const staleEvidence = fakeLedger();
    staleEvidence.tx.paymentEvidence.findFirst.mockResolvedValue({
      status: "matched",
      matchedFinancialsId: "fin-other",
      amountCents: 100_00,
    });
    await expect(postPayment(staleEvidence.tx as never, "org-1", receipt({
      actorKind: "recon-agent",
      postedByEmail: null,
      paymentEvidenceId: "evidence-1",
    }))).rejects.toMatchObject({ reason: "provenance_mismatch" });
    expect(staleEvidence.payments).toHaveLength(0);

    const forgedUserEvidence = fakeLedger();
    forgedUserEvidence.tx.paymentEvidence.findFirst.mockResolvedValue({
      status: "matched",
      matchedFinancialsId: "fin-other",
      amountCents: 100_00,
    });
    await expect(postPayment(forgedUserEvidence.tx as never, "org-1", receipt({
      paymentEvidenceId: "evidence-for-other-invoice",
    }))).rejects.toMatchObject({ reason: "provenance_mismatch" });
    expect(forgedUserEvidence.payments).toHaveLength(0);

    const wrongClaim = fakeLedger();
    wrongClaim.tx.claim.findFirst.mockResolvedValue({
      loadId: "load-other",
      status: "Open",
    });
    await expect(postPayment(wrongClaim.tx as never, "org-1", receipt({
      direction: "shortpay",
      shortPayNotes: "Synthetic chargeback approval",
      shortPayReasonCode: "damage-chargeback",
      claimId: "claim-1",
    }))).rejects.toMatchObject({ reason: "invalid_claim_link" });
    expect(wrongClaim.payments).toHaveLength(0);
  });

  it("accepts a live recon match while stored evidence is still held and unstamped", async () => {
    const state = fakeLedger();
    state.tx.paymentEvidence.findFirst.mockResolvedValue({
      status: "held",
      matchedFinancialsId: null,
      amountCents: 100_00,
    });

    await expect(postPayment(state.tx as never, "org-1", receipt({
      actorKind: "recon-agent",
      postedByEmail: null,
      paymentEvidenceId: "evidence-1",
    }))).resolves.toMatchObject({ deduplicated: false });
    expect(state.payments).toHaveLength(1);
  });

  it("refuses a replay when an old writer changed the locked cache after backfill", async () => {
    const state = fakeLedger();
    await postPayment(state.tx as never, "org-1", receipt());
    state.fin.paidAmountCents = 80_00;

    await expect(postPayment(state.tx as never, "org-1", receipt()))
      .rejects.toMatchObject({ reason: "cutover_drift" });
    expect(state.fin.paidAmountCents).toBe(80_00);
    expect(state.payments).toHaveLength(1);
  });

  it("refuses terminal recon evidence and an active row stamped to another invoice", async () => {
    const terminal = fakeLedger();
    terminal.tx.paymentEvidence.findFirst.mockResolvedValue({
      status: "consumed",
      matchedFinancialsId: "fin-1",
      amountCents: 100_00,
    });
    await expect(postPayment(terminal.tx as never, "org-1", receipt({
      actorKind: "recon-agent",
      postedByEmail: null,
      paymentEvidenceId: "evidence-1",
    }))).rejects.toMatchObject({ reason: "provenance_mismatch" });

    const otherInvoice = fakeLedger();
    otherInvoice.tx.paymentEvidence.findFirst.mockResolvedValue({
      status: "unmatched",
      matchedFinancialsId: "fin-other",
      amountCents: 100_00,
    });
    await expect(postPayment(otherInvoice.tx as never, "org-1", receipt({
      actorKind: "recon-agent",
      postedByEmail: null,
      paymentEvidenceId: "evidence-1",
    }))).rejects.toMatchObject({ reason: "provenance_mismatch" });
  });
});

describe("postReversal", () => {
  it("voids the original, keeps its request key spent, and permits a new-key repost", async () => {
    const state = fakeLedger();
    const posted = await postPayment(state.tx as never, "org-1", receipt());
    const reversed = await postReversal(state.tx as never, "org-1", {
      financialsId: "fin-1",
      reversesPaymentId: posted.payment.id,
      voidReason: "duplicate bank line",
      method: "ach",
      actorKind: "user",
      postedByEmail: "owner@example.com",
    });

    expect(reversed.deduplicated).toBe(false);
    expect(state.payments).toHaveLength(2);
    expect(state.payments[0]).toMatchObject({ voidReason: "duplicate bank line" });
    expect(state.payments[1]).toMatchObject({
      direction: "reversal",
      reversesPaymentId: posted.payment.id,
    });
    expect(state.fin).toMatchObject({
      paidAmountCents: null,
      writeOffCents: null,
      invoiceStatus: "Sent",
      paidDate: null,
    });

    const oldRequestReplay = await postPayment(state.tx as never, "org-1", receipt());
    expect(oldRequestReplay.deduplicated).toBe(true);
    expect(state.payments).toHaveLength(2);

    const repost = await postPayment(state.tx as never, "org-1", receipt({
      requestId: "payment-request-2",
    }));
    expect(repost.deduplicated).toBe(false);
    expect(state.payments).toHaveLength(3);
  });

  it("makes an exact repeated reversal idempotent", async () => {
    const state = fakeLedger();
    const posted = await postPayment(state.tx as never, "org-1", receipt());
    const args = {
      financialsId: "fin-1",
      reversesPaymentId: posted.payment.id,
      voidReason: "duplicate bank line",
      method: "ach",
      actorKind: "user",
      postedByEmail: "owner@example.com",
    };
    const first = await postReversal(state.tx as never, "org-1", args);
    const replay = await postReversal(state.tx as never, "org-1", args);
    expect(replay).toMatchObject({ deduplicated: true, reversal: { id: first.reversal.id } });
    expect(state.payments).toHaveLength(2);
    await expect(postReversal(state.tx as never, "org-1", {
      ...args,
      postedByEmail: "other@example.com",
    })).rejects.toMatchObject({ reason: "reversal_target_already_voided" });
  });

  it("refuses wrong-invoice, reversal-row, method-change, and CAS-loser targets", async () => {
    const wrongInvoice = fakeLedger();
    const wrongInvoicePayment = await postPayment(wrongInvoice.tx as never, "org-1", receipt());
    wrongInvoice.payments[0].financialsId = "fin-other";
    await expect(postReversal(wrongInvoice.tx as never, "org-1", {
      financialsId: "fin-1",
      reversesPaymentId: wrongInvoicePayment.payment.id,
      voidReason: "wrong invoice",
      method: "ach",
      actorKind: "user",
      postedByEmail: "owner@example.com",
    })).rejects.toMatchObject({ reason: "reversal_target_wrong_invoice" });

    const methodChange = fakeLedger();
    const methodPayment = await postPayment(methodChange.tx as never, "org-1", receipt());
    await expect(postReversal(methodChange.tx as never, "org-1", {
      financialsId: "fin-1",
      reversesPaymentId: methodPayment.payment.id,
      voidReason: "wrong method",
      method: "wire",
      actorKind: "user",
      postedByEmail: "owner@example.com",
    })).rejects.toMatchObject({ reason: "invalid_method" });

    const reversalTarget = fakeLedger();
    const original = await postPayment(reversalTarget.tx as never, "org-1", receipt());
    const firstReversal = await postReversal(reversalTarget.tx as never, "org-1", {
      financialsId: "fin-1",
      reversesPaymentId: original.payment.id,
      voidReason: "first reversal",
      method: "ach",
      actorKind: "user",
      postedByEmail: "owner@example.com",
    });
    await expect(postReversal(reversalTarget.tx as never, "org-1", {
      financialsId: "fin-1",
      reversesPaymentId: firstReversal.reversal.id,
      voidReason: "reverse reversal",
      method: "ach",
      actorKind: "user",
      postedByEmail: "owner@example.com",
    })).rejects.toMatchObject({ reason: "reversal_target_is_reversal" });

    const casLoser = fakeLedger();
    const casPayment = await postPayment(casLoser.tx as never, "org-1", receipt());
    casLoser.tx.invoicePayment.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(postReversal(casLoser.tx as never, "org-1", {
      financialsId: "fin-1",
      reversesPaymentId: casPayment.payment.id,
      voidReason: "concurrent reversal",
      method: "ach",
      actorKind: "user",
      postedByEmail: "owner@example.com",
    })).rejects.toMatchObject({ reason: "reversal_target_already_voided" });
  });
});
