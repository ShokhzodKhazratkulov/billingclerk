/**
 * Native finance mutations — Phase 7 slice 2 (payment state).
 *
 * SERVER-ONLY. This module assembles NO money. The payment write itself is
 * `markPaidTx` (src/lib/financials/mark-paid.ts), the ONE shared "book a
 * payment" helper that already encodes the web PUT's contract: a measured
 * amount is required, a COD billed-unpaid row is refused, paidDate stamps
 * append-once, paymentReference fills only-if-empty, and the driver split and
 * Overdue ownership are never touched. Re-deriving any of that here would fork
 * the contract, so this file only decides WHO may call it, WHETHER the load is
 * eligible, and records the command for replay.
 *
 * Idempotency: a phone on a flaky network WILL retry a payment write. Every
 * mutation carries a client `requestId`, unique per tenant. A replay returns
 * the recorded result WITHOUT re-applying the write, so the second attempt is a
 * no-op rather than a double-booking.
 */
import "server-only";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { markPaidTx, MarkPaidError } from "@/lib/financials/mark-paid";
import { markPaidIneligibleReason } from "@/lib/mark-paid-eligibility";
import { isBilled } from "@/lib/invoice-status";
import { logAction } from "@/lib/audit";
import { toDayStringUTC } from "@/lib/date-utils";
import type { MobileContext } from "@/lib/mobile/context";
import type { MobileMarkPaidResult } from "@/lib/mobile/finance-contract";

type Db = Prisma.TransactionClient;

/** Roles allowed to move money from the native app. Mirrors MONEY_ROLES in
 *  capabilities.ts (`money.manage`); re-checked here so the route cannot be the
 *  only gate (C-2). */
const MONEY_MANAGE_ROLES = new Set(["owner", "admin", "accountant"]);

export const mobileMarkPaidSchema = z.object({
  requestId: z
    .string()
    .min(8, "requestId must be at least 8 characters")
    .max(128, "requestId is too long")
    .regex(/^[A-Za-z0-9._:-]+$/, "requestId contains unsupported characters"),
  /** The MEASURED amount received, integer cents. Required — a Paid invoice
   *  with an unknown received amount is the C-5 ambiguity the app refuses. No
   *  gross-default: the actor states what actually arrived. */
  amountCents: z
    .number()
    .int("amountCents must be integer cents")
    .nonnegative("amountCents cannot be negative")
    .max(
      100_000_000_00,
      "amountCents exceeds the maximum bookable payment"
    ),
  /** Day-grain payment date (YYYY-MM-DD). Absent → the server clock. Never a
   *  device-supplied timestamp: a wrong phone clock must not stamp the books. */
  paidOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "paidOn must be YYYY-MM-DD")
    .optional(),
  paymentReference: z.string().trim().max(200).optional(),
});

export type MobileMarkPaidInput = z.infer<typeof mobileMarkPaidSchema>;

export type MarkPaidCommandResult =
  | { ok: true; replayed: boolean; result: MobileMarkPaidResult }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "forbidden" }
  | { ok: false; reason: "idempotency_collision" }
  | { ok: false; reason: "ineligible"; detail: "cod" | "unbilled" | "paid" }
  | { ok: false; reason: "amount_required" };

/** Parse a YYYY-MM-DD day into UTC midnight. Day-grain in, day-grain out: a
 *  Date built from a local-time string can shift backwards a day in US zones. */
function paidDateFromDay(day: string | undefined, now: Date): Date {
  if (!day) return now;
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/**
 * Book a payment on one load from the native app.
 *
 * Runs entirely inside the caller's RLS-scoped transaction so the replay check,
 * the eligibility re-read, and the write are ONE atomic unit — there is no
 * window in which a concurrent request sees a half-applied payment.
 */
export async function executeMobileMarkPaid(
  actor: MobileContext,
  loadId: string,
  input: MobileMarkPaidInput,
  metadata: { ip?: string; userAgent?: string },
  tx: Db,
  now: Date = new Date()
): Promise<MarkPaidCommandResult> {
  // Capability re-check. The client is told `canMarkPaid` so it can draw the
  // control, but a drawn control is not a permission (C-2).
  if (!MONEY_MANAGE_ROLES.has(actor.role)) return { ok: false, reason: "forbidden" };

  // Serialize every replay of one idempotency key before anything else, so two
  // concurrent retries of the SAME requestId cannot both miss the replay row
  // and both proceed to write.
  const lockKey = `${actor.orgId}:finance:${input.requestId}`;
  await takeAdvisoryXactLock(tx, lockKey);

  const replay = await tx.mobileFinanceCommand.findFirst({
    where: { orgId: actor.orgId, requestId: input.requestId },
    select: { loadId: true, command: true, amountCents: true, resultJson: true },
  });
  if (replay) {
    // A requestId reused for a DIFFERENT load or amount is a client bug, not a
    // retry. Returning the original result would silently discard the second
    // intent, so refuse it loudly.
    if (
      replay.loadId !== loadId ||
      replay.command !== "mark-paid" ||
      replay.amountCents !== input.amountCents
    ) {
      return { ok: false, reason: "idempotency_collision" };
    }
    return {
      ok: true,
      replayed: true,
      result: JSON.parse(replay.resultJson) as MobileMarkPaidResult,
    };
  }

  // Lock the target load so its eligibility cannot change between the check and
  // the write.
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Load"
    WHERE id = ${loadId} AND "orgId" = ${actor.orgId}
    FOR UPDATE
  `;
  if (locked.length === 0) return { ok: false, reason: "not_found" };

  const load = await tx.load.findFirst({
    where: { id: loadId, orgId: actor.orgId },
    select: {
      id: true,
      loadNumber: true,
      paymentMethod: true,
      financials: {
        select: { id: true, invoiceNumber: true, invoiceStatus: true },
      },
    },
  });
  if (!load?.financials) return { ok: false, reason: "not_found" };

  // Same shared predicate the read surface uses, so "the button was enabled"
  // and "the write was allowed" can never disagree.
  const ineligible = markPaidIneligibleReason({
    paymentMethod: load.paymentMethod,
    invoiceNumber: load.financials.invoiceNumber,
    invoiceStatus: load.financials.invoiceStatus,
    billed: isBilled(load.financials.invoiceNumber, load.financials.invoiceStatus),
  });
  if (ineligible) return { ok: false, reason: "ineligible", detail: ineligible };

  const paidDate = paidDateFromDay(input.paidOn, now);

  let written;
  try {
    written = await markPaidTx(tx, actor.orgId, {
      requestId: `mobile-finance:${input.requestId}`,
      financialsId: load.financials.id,
      amountCents: input.amountCents,
      paidDate,
      paymentReference: input.paymentReference,
      method: "unknown",
      actorKind: "user",
      postedByUserId: actor.userId,
      postedByEmail: actor.email,
    });
  } catch (error) {
    // A typed refusal from the shared helper is an actionable outcome, never a
    // 500. `cod_billed_unpaid` is already screened above, but the helper is the
    // authority and may refuse for its own reasons.
    if (error instanceof MarkPaidError) {
      if (error.reason === "amount_required") return { ok: false, reason: "amount_required" };
      if (error.reason === "cod_billed_unpaid") {
        return { ok: false, reason: "ineligible", detail: "cod" };
      }
      return { ok: false, reason: "not_found" };
    }
    throw error;
  }

  const result: MobileMarkPaidResult = {
    loadId: load.id,
    loadNumber: load.loadNumber,
    state: "Paid",
    paidCents: written.after.paidAmountCents,
    paidDay: written.after.paidDate ? toDayStringUTC(written.after.paidDate) : null,
    paymentReference: written.after.paymentReference,
  };

  await tx.mobileFinanceCommand.create({
    data: {
      orgId: actor.orgId,
      requestId: input.requestId,
      command: "mark-paid",
      loadId: load.id,
      actorUserId: actor.userId,
      actorRole: actor.role,
      amountCents: input.amountCents,
      resultJson: JSON.stringify(result),
    },
  });

  await logAction(
    actor,
    {
      action: "load.markPaid",
      entityType: "Financials",
      entityId: load.financials.id,
      changes: { before: written.before, after: written.after },
      route: "POST /api/mobile/v1/finance/loads/[loadId]/mark-paid",
      ip: metadata.ip,
      userAgent: metadata.userAgent,
    },
    tx
  );

  return { ok: true, replayed: false, result };
}
