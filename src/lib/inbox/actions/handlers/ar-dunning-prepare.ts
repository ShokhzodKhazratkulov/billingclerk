/**
 * THE PRE-SEND RE-DERIVE for `ar.send_dunning` — everything the email will say,
 * rebuilt from LIVE rows, before a byte leaves the process.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY A PROPOSAL IS NEVER THE MESSAGE (DEFECT_LOG C-2, with a customer watching)
 * ────────────────────────────────────────────────────────────────────────────
 * `InboxItem.proposedArgs` carries the draft a producer wrote — the covered
 * invoices, the amounts, the rendered prose. The spine's own schema comment is
 * blunt about its status: "an LLM may propose; only code disposes. `proposedArgs`
 * is INERT JSON until the executor parses it against the action's own schema."
 *
 * So nothing in the draft is trusted as a fact:
 *  · the covered invoice ids are re-read from `Financials`, and every one must
 *    still be BILL-method, still in a chaseable status, and still unpaid — the
 *    same GATE 2.5 chaseability check `ar-agent/execute.ts` runs, for the same
 *    reason (an invoice paid between page load and click);
 *  · every AMOUNT is taken from the live `Financials.grossRate`, never from the
 *    draft. If they disagree, the draft is stale and nothing sends. An email
 *    quoting a number the ledger no longer holds is a demand for money we are
 *    not owed, sent to a customer, in writing;
 *  · the SUBJECT and BODY are re-rendered by `ar-agent/templates.ts` from the
 *    live-rebuilt context. The operator's stored prose overrides are re-applied,
 *    because the safe-edit surface is explicitly prose-only — "prose can never
 *    touch a money number, the level, or the recipient";
 *  · the RECIPIENT is re-resolved from `Customer`, and a `parsed` email source
 *    refuses outright (an address we scraped is not an address we may dun).
 *
 * SERVER-ONLY. Split from ./ar-dunning.ts on a real seam (this module DERIVES,
 * that one DISPATCHES) rather than because of a line count.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import { MoneyError } from "@/lib/money";
import { invoiceArBalanceCents } from "@/lib/payments/payment-view";
import { daysUntilDue } from "@/lib/date-utils";
import {
  parseDunningPayload,
  DunningPayloadError,
  type DunningPayload,
} from "@/lib/ar-agent/dunning-payload";
import { CHASEABLE_STATUSES } from "@/lib/ar-agent/propose";
import {
  renderDunningTemplate,
  renderDunningTemplateWithOverrides,
  type DunningContext,
  type DunningLevel,
  type DunningLineItem,
} from "@/lib/ar-agent/templates";
import { evaluateArSendEligibility } from "@/lib/ar-agent/send-authorization";
import { hashArDunningPayload } from "@/lib/ar-agent/send-payload";
import type { InboxItemRow } from "../../command-rows";

/** Why a dunning draft cannot be sent right now. Every value is a sentence the
 *  operator sees on the card — C-18: name the fact that decides. */
export type ArDunningRefusal =
  | { readonly kind: "gone"; readonly reason: string }
  | { readonly kind: "stale"; readonly reason: string };

export interface ArDunningPlan {
  readonly customerId: string;
  readonly brokerName: string;
  readonly toEmail: string;
  readonly level: DunningLevel;
  readonly subject: string;
  readonly body: string;
  /** One entry per covered invoice — the `DunningEvent` fan-out's routing keys,
   *  each carrying ITS OWN ladder level (never the broker statement's MAX). */
  readonly coveredInvoices: readonly { financialsId: string; perInvoiceLevel: DunningLevel }[];
  readonly connectionId: string;
  readonly authorizedByUserId: string;
  readonly authorizationVersion: number;
  /** The content fingerprint stored with the Gmail send attempt. A retry whose
   *  content drifted lands on `kind:"conflict"` and is REFUSED, never sent. */
  readonly payloadHash: string;
  /** Summed live gross across the covered invoices, integer cents. */
  readonly totalCents: number;
}

/** The draft, parsed and hard-validated. `null` when the item carries none or
 *  the stored JSON is malformed — both are `gone`, not `stale`: there is no
 *  message to send and no amount of waiting produces one. */
function readDraft(item: InboxItemRow): DunningPayload | null {
  if (item.proposedArgs === null || typeof item.proposedArgs !== "object") return null;
  try {
    // The EXISTING validator, with its hard invariants: level === context.level
    // (a tampered level could email private level-4 commentary to a broker), a
    // non-empty items[], integer cents everywhere. Re-implementing it here would
    // be C-17 with an outbound email on the end of it.
    return parseDunningPayload(JSON.stringify(item.proposedArgs));
  } catch (e) {
    if (e instanceof DunningPayloadError) return null;
    throw e;
  }
}

/**
 * Rebuild the whole send from live rows, or say why it cannot be built.
 *
 * Runs inside the CALLER's transaction: `preconditions` calls it in the claim
 * transaction (its refusal becomes the card's stated reason), and `execute`
 * calls it again in its own read transaction immediately before the send. The
 * second call is the authority — the first exists so a drifted draft produces a
 * clean receipt instead of a throw.
 */
export async function prepareArDunning(
  tx: Prisma.TransactionClient,
  orgId: string,
  item: InboxItemRow,
  now: Date
): Promise<ArDunningPlan | ArDunningRefusal> {
  const draft = readDraft(item);
  if (draft === null) {
    return { kind: "gone", reason: "this card carries no readable dunning draft to send" };
  }
  if (draft.level === 4) {
    // A level-4 rung is an INTERNAL call note — "the agent stops emailing and
    // raises a flag for a human to telephone the broker". There is no dispatch
    // machinery for that channel anywhere in the tree, and this action is an
    // email action. Refusing is the only honest answer.
    return {
      kind: "stale",
      reason: "this draft is a level-4 internal call note, not an email — phone the broker instead",
    };
  }

  const coveredIds = draft.context.items.map((it) => it.financialsId);
  // GATE 2.5, ported: BILL method, chaseable status, and `paidDate: null` as a
  // POSITIVE predicate (C-1 — `{ not: … }` on a nullable column drops NULLs,
  // which here would drop exactly the unpaid rows we are selecting for).
  const live = await tx.financials.findMany({
    where: {
      orgId,
      id: { in: coveredIds },
      invoiceStatus: { in: [...CHASEABLE_STATUSES] },
      paidDate: null,
      load: { orgId, paymentMethod: "BILL" },
    },
    select: {
      id: true,
      grossRate: true,
      invoiceAccessorialCents: true,
      paidAmountCents: true,
      writeOffCents: true,
      invoiceNumber: true,
      dueDate: true,
      load: { select: { id: true, loadNumber: true } },
    },
  });
  if (live.length !== coveredIds.length) {
    return {
      kind: "stale",
      reason:
        `${coveredIds.length - live.length} of ${coveredIds.length} covered invoices are no longer ` +
        `chaseable — they were paid, voided, or moved off billed terms since this draft was written`,
    };
  }

  const byId = new Map(live.map((row) => [row.id, row]));
  const items: DunningLineItem[] = [];
  let totalCents = 0;
  for (const drafted of draft.context.items) {
    const row = byId.get(drafted.financialsId);
    if (row === undefined) {
      return { kind: "stale", reason: `invoice ${drafted.financialsId} is no longer chaseable` };
    }
    if (!Number.isInteger(row.grossRate) || !Number.isInteger(row.invoiceAccessorialCents)) {
      // C-5: throw on garbage rather than emailing a coerced number.
      throw new MoneyError(
        `ar.send_dunning: invoice ${row.id} has a non-integer gross (${JSON.stringify(row.grossRate)})`
      );
    }
    const liveCents = invoiceArBalanceCents(
      row.grossRate,
      row.paidAmountCents,
      row.writeOffCents,
      row.invoiceAccessorialCents,
    );
    if (liveCents !== drafted.grossRateCents) {
      return {
        kind: "stale",
        reason:
          `invoice ${row.id} now has ${liveCents} cents open, not the ${drafted.grossRateCents} ` +
          `this draft quotes — refusing to email an amount the ledger no longer holds`,
      };
    }
    totalCents += liveCents;
    items.push({
      financialsId: row.id,
      invoiceNumber: row.invoiceNumber,
      loadNumber: row.load?.loadNumber ?? null,
      loadId: row.load?.id ?? row.id,
      grossRateCents: liveCents,
      dueDate: row.dueDate,
      // ONE date authority (`date-utils.ts`). `daysUntilDue` is negative once a
      // due date has passed, and "days PAST due" is its negation — never a
      // hand-rolled millisecond subtraction. It returns `null` for an absent or
      // unparseable date, which reads as "not past due" (0) rather than as a
      // fabricated age.
      daysPastDue: -(daysUntilDue(row.dueDate, now) ?? 0),
      perInvoiceLevel: drafted.perInvoiceLevel,
    });
  }

  const customer = await tx.customer.findFirst({
    where: { orgId, id: draft.customerId },
    select: { id: true, name: true, email: true, emailSource: true },
  });
  if (customer === null) {
    return { kind: "gone", reason: "the broker this draft chases no longer exists" };
  }
  const toEmail = customer.email?.trim() ?? "";
  if (toEmail.length === 0) {
    return { kind: "stale", reason: "this broker has no email address on file" };
  }
  if (customer.emailSource === "parsed") {
    // An address extracted from a document is not an address a human confirmed.
    // `ar-agent/execute.ts` routes exactly this case away from the mailbox.
    return {
      kind: "stale",
      reason: "this broker's email was parsed from a document and has not been confirmed by a human",
    };
  }

  const org = await tx.organization.findFirst({ where: { id: orgId }, select: { name: true } });

  const context: DunningContext = {
    level: draft.context.level,
    brokerName: customer.name,
    orgName: org?.name ?? draft.context.orgName,
    items,
    totalCents,
    ...(draft.context.brokenPromise ? { brokenPromise: draft.context.brokenPromise } : {}),
  };
  // Prose overrides are re-applied; the canonical invoice table is machine-
  // rendered from the LIVE context regardless of them.
  const rendered =
    draft.overrides !== undefined
      ? renderDunningTemplateWithOverrides(context, draft.overrides)
      : renderDunningTemplate(context);

  const eligibility = await evaluateArSendEligibility(tx, orgId);
  if (!eligibility.ok) {
    // "Our grant lapsed" is a configuration fact about US, not a business fact
    // about the broker — so it refuses without writing any ladder trace.
    return {
      kind: "stale",
      reason: `the collections send authorization is not usable (${eligibility.code})`,
    };
  }

  return {
    customerId: customer.id,
    brokerName: customer.name,
    toEmail,
    level: draft.context.level,
    subject: rendered.subject,
    body: rendered.body,
    coveredInvoices: items.map((it) => ({
      financialsId: it.financialsId,
      perInvoiceLevel: it.perInvoiceLevel,
    })),
    connectionId: eligibility.connectionId,
    authorizedByUserId: eligibility.authorizedByUserId,
    authorizationVersion: eligibility.settingsVersion,
    payloadHash: hashArDunningPayload({
      connectionId: eligibility.connectionId,
      to: toEmail,
      subject: rendered.subject,
      body: rendered.body,
    }),
    totalCents,
  };
}

export function isArDunningRefusal(
  value: ArDunningPlan | ArDunningRefusal
): value is ArDunningRefusal {
  return "kind" in value;
}
