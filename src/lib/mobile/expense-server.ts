/**
 * Driver expenses — Phase 7 slice 4. SERVER-ONLY (pulls db/with-org via RLS).
 *
 * The separation-of-duties rule is the whole point of this module: a driver
 * SUBMITS and the office DECIDES, and those are different columns written by
 * different actors. `decideDriverExpense` refuses a decision from the account
 * that submitted the claim even when that account otherwise holds
 * `expenses.approve`, so an office user who files their own expense cannot
 * approve it.
 *
 * Approval does NOT move money. It marks the claim payable; carrying it into a
 * statement stays the job of settlement assembly, which remains the single
 * writer of settlement money.
 */
import "server-only";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { logAction } from "@/lib/audit";
import { toDayStringUTC } from "@/lib/date-utils";
import {
  MAX_EXPENSE_CENTS,
  MAX_EXPENSE_NOTE,
  expenseDayIssue,
} from "@/lib/mobile/expense-policy";
import type { MobileContext } from "@/lib/mobile/context";
import {
  isDriverExpenseCategory,
  type DriverExpenseCategory,
  type DriverExpenseStatus,
  type MobileDriverExpense,
  type MobileExpenseSummary,
} from "@/lib/mobile/expense-contract";

type Db = Prisma.TransactionClient;

/** Row ceiling for the expense window, reported to the client rather than
 *  silently presented as the complete book. */
export const MOBILE_EXPENSE_LIMIT = 200;

const EXPENSE_SELECT = {
  id: true,
  driverId: true,
  loadId: true,
  category: true,
  amountCents: true,
  incurredOn: true,
  note: true,
  receiptKey: true,
  status: true,
  submittedByUserId: true,
  submittedAt: true,
  decidedAt: true,
  decisionNote: true,
  driver: { select: { name: true } },
  load: { select: { loadNumber: true } },
} as const;

type ExpenseRow = {
  id: string;
  driverId: string;
  loadId: string | null;
  category: string;
  amountCents: number;
  incurredOn: Date;
  note: string | null;
  receiptKey: string | null;
  status: string;
  submittedByUserId: string;
  submittedAt: Date;
  decidedAt: Date | null;
  decisionNote: string | null;
  driver: { name: string | null } | null;
  load: { loadNumber: string | null } | null;
};

function asCategory(value: string): DriverExpenseCategory {
  return isDriverExpenseCategory(value) ? value : "other";
}

function asStatus(value: string): DriverExpenseStatus {
  if (value === "Approved" || value === "Rejected") return value;
  return "Submitted";
}

function project(
  row: ExpenseRow,
  actor: { userId: string; canApprove: boolean }
): MobileDriverExpense {
  return {
    id: row.id,
    driverId: row.driverId,
    driverName: row.driver?.name ?? null,
    loadId: row.loadId,
    loadNumber: row.load?.loadNumber ?? null,
    category: asCategory(row.category),
    amountCents: row.amountCents,
    incurredOn: toDayStringUTC(row.incurredOn),
    note: row.note,
    // The KEY is never sent to the client: a storage pointer in a shared bucket
    // is a capability, and row scope is not pointer scope. The app asks for a
    // short-lived URL through a separate authorized read.
    hasReceipt: row.receiptKey !== null,
    status: asStatus(row.status),
    submittedAt: row.submittedAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    decisionNote: row.decisionNote,
    canDecide:
      actor.canApprove &&
      row.status === "Submitted" &&
      row.submittedByUserId !== actor.userId,
  };
}

export const mobileExpenseSubmitSchema = z.object({
  requestId: z
    .string()
    .min(8, "requestId must be at least 8 characters")
    .max(128, "requestId is too long")
    .regex(/^[A-Za-z0-9._:-]+$/, "requestId contains unsupported characters"),
  category: z
    .string()
    .refine(isDriverExpenseCategory, "Unknown expense category"),
  /** Integer cents, strictly positive. A zero-dollar claim is nonsense, not a
   *  valid submission; the DB carries the same CHECK so no future caller can
   *  book one either (C-5). */
  amountCents: z
    .number()
    .int("amountCents must be integer cents")
    .positive("An expense must be greater than zero")
    .max(MAX_EXPENSE_CENTS, "amountCents exceeds the maximum expense claim"),
  // The acceptance window is owned ONCE, in expense-policy (shared with the
  // mobile form, which draws its inline errors from the same import). The
  // regex stays for its message; expenseDayIssue is total over garbage, so
  // the refines survive input the regex already rejected.
  incurredOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "incurredOn must be YYYY-MM-DD")
    .refine(
      (day) => expenseDayIssue(day) !== "format",
      "incurredOn is not a real calendar day"
    )
    .refine(
      (day) => expenseDayIssue(day) !== "future",
      "incurredOn cannot be in the future"
    )
    .refine(
      (day) => expenseDayIssue(day) !== "too-old",
      "incurredOn is more than two years old — check the date"
    ),
  loadId: z.string().min(1).optional(),
  note: z.string().trim().max(MAX_EXPENSE_NOTE).optional(),
});

export type MobileExpenseSubmitInput = z.infer<typeof mobileExpenseSubmitSchema>;

export const mobileExpenseDecisionSchema = z.object({
  decision: z.enum(["Approved", "Rejected"]),
  note: z.string().trim().max(500).optional(),
});

export type MobileExpenseDecisionInput = z.infer<
  typeof mobileExpenseDecisionSchema
>;

export type ExpenseSubmitResult =
  | { ok: true; replayed: boolean; expense: MobileDriverExpense }
  | { ok: false; reason: "no_driver_profile" }
  | { ok: false; reason: "load_not_found" }
  | { ok: false; reason: "idempotency_collision" };

export type ExpenseDecisionResult =
  | { ok: true; expense: MobileDriverExpense }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "self_approval" }
  | { ok: false; reason: "already_decided"; status: DriverExpenseStatus };

/** UTC-midnight Date for a YYYY-MM-DD day, so a stored day cannot drift
 *  backwards when read in a US time zone. */
function dayToUtcDate(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/**
 * Submit one expense claim. Idempotent on `requestId` — an offline phone
 * retrying a submit must not create a second claim for the same money.
 */
export async function submitDriverExpense(
  actor: MobileContext,
  input: MobileExpenseSubmitInput,
  metadata: { ip?: string; userAgent?: string },
  tx: Db
): Promise<ExpenseSubmitResult> {
  if (!actor.driverId) return { ok: false, reason: "no_driver_profile" };

  const lockKey = `${actor.orgId}:expense:${input.requestId}`;
  await takeAdvisoryXactLock(tx, lockKey);

  const replay = await tx.driverExpense.findFirst({
    where: { orgId: actor.orgId, requestId: input.requestId },
    select: EXPENSE_SELECT,
  });
  if (replay) {
    // A reused requestId is a replay ONLY if every business field matches.
    // Comparing amount alone silently discarded a corrected category/date/load
    // on retry: the driver fixed the draft after a timeout, resubmitted under
    // the preserved id, and got "Submitted" while their correction was thrown
    // away. A mismatch is a collision — the client rotates the id and refiles.
    const differs =
      replay.amountCents !== input.amountCents ||
      replay.driverId !== actor.driverId ||
      replay.category !== input.category ||
      toDayStringUTC(replay.incurredOn) !== input.incurredOn ||
      (replay.loadId ?? null) !== (input.loadId ?? null) ||
      (replay.note ?? null) !== (input.note ?? null);
    if (differs) {
      return { ok: false, reason: "idempotency_collision" };
    }
    return {
      ok: true,
      replayed: true,
      expense: project(replay as ExpenseRow, { userId: actor.userId, canApprove: false }),
    };
  }

  // A driver may only attach their OWN load. Scoping by driverId here stops a
  // claim being pinned to another driver's trip.
  if (input.loadId) {
    const load = await tx.load.findFirst({
      where: { id: input.loadId, orgId: actor.orgId, driverId: actor.driverId },
      select: { id: true },
    });
    if (!load) return { ok: false, reason: "load_not_found" };
  }

  const created = await tx.driverExpense.create({
    data: {
      orgId: actor.orgId,
      driverId: actor.driverId,
      loadId: input.loadId ?? null,
      category: input.category,
      amountCents: input.amountCents,
      incurredOn: dayToUtcDate(input.incurredOn),
      note: input.note ?? null,
      status: "Submitted",
      submittedByUserId: actor.userId,
      requestId: input.requestId,
    },
    select: EXPENSE_SELECT,
  });

  await logAction(
    actor,
    {
      action: "expense.submit",
      entityType: "DriverExpense",
      entityId: created.id,
      changes: {
        after: {
          driverId: created.driverId,
          amountCents: created.amountCents,
          category: created.category,
          status: created.status,
        },
      },
      route: "POST /api/mobile/v1/finance/expenses",
      ip: metadata.ip,
      userAgent: metadata.userAgent,
    },
    tx
  );

  return {
    ok: true,
    replayed: false,
    expense: project(created as ExpenseRow, {
      userId: actor.userId,
      canApprove: false,
    }),
  };
}

/**
 * Approve or reject one claim.
 *
 * Refuses a decision by the submitting account (separation of duties) and a
 * decision on an already-decided row (the FOR UPDATE lock makes that check
 * race-free — two approvers tapping at once cannot both win).
 */
export async function decideDriverExpense(
  actor: MobileContext,
  expenseId: string,
  input: MobileExpenseDecisionInput,
  metadata: { ip?: string; userAgent?: string },
  tx: Db,
  now: Date = new Date()
): Promise<ExpenseDecisionResult> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "DriverExpense"
    WHERE id = ${expenseId} AND "orgId" = ${actor.orgId}
    FOR UPDATE
  `;
  if (locked.length === 0) return { ok: false, reason: "not_found" };

  const existing = await tx.driverExpense.findFirst({
    where: { id: expenseId, orgId: actor.orgId },
    select: { id: true, status: true, submittedByUserId: true, amountCents: true },
  });
  if (!existing) return { ok: false, reason: "not_found" };

  // Nobody approves their own money — even an owner. The capability check on
  // the route is about ROLE; this is about identity.
  if (existing.submittedByUserId === actor.userId) {
    return { ok: false, reason: "self_approval" };
  }
  if (existing.status !== "Submitted") {
    return { ok: false, reason: "already_decided", status: asStatus(existing.status) };
  }

  const updated = await tx.driverExpense.update({
    where: { id: existing.id },
    data: {
      status: input.decision,
      decidedByUserId: actor.userId,
      decidedAt: now,
      decisionNote: input.note ?? null,
    },
    select: EXPENSE_SELECT,
  });

  await logAction(
    actor,
    {
      action: input.decision === "Approved" ? "expense.approve" : "expense.reject",
      entityType: "DriverExpense",
      entityId: updated.id,
      changes: {
        before: { status: existing.status },
        after: {
          status: updated.status,
          amountCents: updated.amountCents,
          note: input.note ?? null,
        },
      },
      route: "POST /api/mobile/v1/finance/expenses/[expenseId]/decision",
      ip: metadata.ip,
      userAgent: metadata.userAgent,
    },
    tx
  );

  return {
    ok: true,
    expense: project(updated as ExpenseRow, {
      userId: actor.userId,
      canApprove: true,
    }),
  };
}

/**
 * The expense window for this actor. A driver sees ONLY their own claims; an
 * office actor with `expenses.approve` sees the whole org. The scope is decided
 * from the authenticated context, never from a request parameter.
 */
export async function readDriverExpenses(
  actor: MobileContext,
  options: { canApprove: boolean },
  tx: Db
): Promise<{ expenses: MobileDriverExpense[]; summary: MobileExpenseSummary }> {
  const scope = options.canApprove
    ? { orgId: actor.orgId }
    : { orgId: actor.orgId, driverId: actor.driverId ?? "__none__" };

  const rows = (await tx.driverExpense.findMany({
    where: scope,
    select: EXPENSE_SELECT,
    orderBy: [{ submittedAt: "desc" }, { id: "asc" }],
    take: MOBILE_EXPENSE_LIMIT + 1,
  })) as ExpenseRow[];

  const truncated = rows.length > MOBILE_EXPENSE_LIMIT;
  const window = truncated ? rows.slice(0, MOBILE_EXPENSE_LIMIT) : rows;

  let submittedCount = 0;
  let submittedCents = 0;
  let approvedCents = 0;
  for (const row of window) {
    if (row.status === "Submitted") {
      submittedCount += 1;
      submittedCents += row.amountCents;
    } else if (row.status === "Approved") {
      approvedCents += row.amountCents;
    }
  }

  return {
    expenses: window.map((row) =>
      project(row, { userId: actor.userId, canApprove: options.canApprove })
    ),
    summary: { submittedCount, submittedCents, approvedCents, truncated },
  };
}
