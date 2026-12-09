/**
 * `ar.send_dunning` — THE ONLY REMOTE ACTION IN THE SYSTEM.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHAT THE EXECUTOR OWNS, AND WHAT THIS FILE OWNS
 * ────────────────────────────────────────────────────────────────────────────
 * `executor-remote.ts` is the claim / stamp / send / verify / settle sandwich,
 * and it already carries the three MEASURED guards this send is entitled to:
 *
 *   TX A   claim + command Processing + `InboxItem.sendLeaseExpiresAt` + audit
 *   TX A2  ONE STATEMENT: stamp `dispatchedAt`.  **stamped !== 1 ⇒ STOP.**
 *   ——     lease renew on an EXACT-EQUALITY CAS, immediately before the call
 *   ——     execute()        ← this file, OUTSIDE any transaction
 *   ——     verifyOutcome()  ← this file, OUTSIDE any transaction
 *   TX B   recordOutcome() ← this file, INSIDE the settle transaction
 *          → command terminal (a lost CAS THROWS, rolling recordOutcome back)
 *          → observe() ← this file → item → audit
 *
 * So this handler does not re-implement the lease, the stamp or the lost-race
 * rollback: it INHABITS them. What it adds is the AR-specific evidence chain,
 * ported from `ar-agent/send-dispatch.ts` + `finalize.ts`:
 *
 *  1. **A DURABLE `GmailSendAttempt` ROW BEFORE ANY BYTE LEAVES.** `claimGmailSend`
 *     creates it, and it is the first link in the whole evidence chain — the
 *     thing that makes "absent attempt row ⇒ nothing was sent" a fact rather
 *     than a hope.
 *  2. **`accepted` IS ONLY EVER CONSTRUCTIBLE FROM GMAIL'S OWN RESPONSE.**
 *     `sendGmailMessage` resolves only when the response parsed to a non-empty
 *     `id` AND `threadId`; the replay arm carries the ids the ledger already
 *     holds. Nothing here derives success from the absence of an error, from
 *     elapsed time, or from the recipient.
 *  3. **ONE `DunningEvent` PER COVERED INVOICE, sharing ONE pinned `sendId`**,
 *     each carrying ITS OWN `perInvoiceLevel` (never the broker statement's MAX
 *     — that would poison per-invoice ladder history), written INSIDE TX B so a
 *     lost settle CAS rolls them back. `finalize.ts`: "events without a
 *     corresponding status flip are fabricated send history."
 *
 * ────────────────────────────────────────────────────────────────────────────
 * TWO HONEST DIVERGENCES FROM THE LEGACY PATH, stated rather than buried
 * ────────────────────────────────────────────────────────────────────────────
 * (a) **The dispatch record is DERIVED, not pinned in the claim transaction.**
 *     The legacy path freezes branch/recipient/requestId/mailbox/version into
 *     `AgentAction.payload` at claim time because its recovery path re-reads
 *     them hours later. Here `requestId` and `sendId` are DERIVED FROM THE
 *     COMMAND ID — deterministic, unique per decision, and stable across every
 *     retry of that decision — and the mailbox/version are re-read immediately
 *     before the send. The protection the pin bought (a mailbox re-pointed
 *     between claim and send) is bought instead by that re-read, which is
 *     strictly closer to the irreversible call.
 * (b) **An `unknown` send writes NO `DunningEvent`.** `executor-remote.ts`
 *     terminalizes an unverifiable send through `settleUnknown`, which writes no
 *     domain rows at all; `recordOutcome` never runs. The durable trace is the
 *     `GmailSendAttempt` row (status `Unknown`, holding whatever Gmail did say)
 *     plus the `Unknown` command, and the item is left `Blocked` and VISIBLE.
 *     That is a smaller ladder trace than the legacy finalize writes, and it is
 *     the conservative direction: a fabricated `unknown` event would consume a
 *     ladder rung for a message nobody can show was sent.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { claimGmailSend, finishGmailSendAttempt } from "@/lib/gmail/send-attempt";
import { classifyArSendFailure } from "@/lib/ar-agent/send-payload";
import { dunningTransport } from "./ar-dunning-transport";
import type { sendDunningArgsSchema } from "../catalog";
import type {
  InboxEffectResult,
  InboxObservation,
  InboxPreconditionResult,
  InboxRemoteExecuteContext,
  InboxRemoteHandler,
  InboxVerifiedOutcome,
} from "../handler-contract";
import { baseItemPrecondition, itemExposure } from "./common";
import { isArDunningRefusal, prepareArDunning, type ArDunningPlan } from "./ar-dunning-prepare";

type SendDunningArgs = z.infer<typeof sendDunningArgsSchema>;

/**
 * The Gmail dedupe key. Namespaced exactly like `arSendRequestId` so the inbox
 * can never collide with the legacy AR path or the customer-update feature
 * inside the same (connectionId, userId) key space, and DERIVED FROM THE COMMAND
 * ID so every retry of one decision derives the same key and is deduped, while a
 * genuinely new decision (a new command) is not.
 */
function inboxSendRequestId(commandId: string): string {
  return `inbox-dunning:${commandId}`;
}

/** The send unit the blast cap counts by (`DISTINCT COALESCE(sendId, id)`), and
 *  the key `observe()` counts events under. One command = one email, forever. */
function inboxSendId(commandId: string): string {
  return commandId;
}

export const sendDunningHandler: InboxRemoteHandler<SendDunningArgs> = {
  actionId: "ar.send_dunning",
  effectClass: "remote",
  summaryKeys: [
    "sendId",
    "customerId",
    "toEmail",
    "level",
    "invoiceCount",
    "totalCents",
    // The covered set rides as a compact STRING — see `encodeCovered`.
    "coveredInvoices",
    "attemptId",
    "gmailMessageId",
    "gmailThreadId",
    "dispatchOutcome",
    "errorCode",
    "failureReason",
    // WHICH AUTHORIZATION APPROVED THIS SEND (C-19). It is already on the
    // `GmailSendAttempt` row, but that row is a TRANSPORT ledger keyed by
    // provider identity — answering "under whose standing approval did this
    // customer-facing email go out?" from the DECISION's own receipt should not
    // require a join into a different subsystem.
    "connectionId",
    "authorizedByUserId",
    "authorizationVersion",
  ],
  exposure: itemExposure,

  async preconditions(tx, orgId, item): Promise<InboxPreconditionResult> {
    const base = await baseItemPrecondition(tx, orgId, item);
    if (base.outcome !== "fresh") return base;
    // The FULL re-derive, in the claim transaction. Its refusal sentence becomes
    // the card's `blockedReason`, which is the only place an operator learns
    // that (say) the mailbox grant lapsed.
    const plan = await prepareArDunning(tx, orgId, item, new Date());
    if (isArDunningRefusal(plan)) {
      return { outcome: plan.kind, reason: plan.reason };
    }
    return {
      outcome: "fresh",
      reason: `${plan.coveredInvoices.length} invoices are still chaseable and the mailbox is authorized`,
    };
  },

  /**
   * OUTSIDE EVERY TRANSACTION — you cannot put an irreversible SMTP call inside
   * one, which is the entire justification for this lane.
   *
   * It NEVER THROWS for a business refusal. A throw here is classified by the
   * executor as post-dispatch ambiguity (`Unknown`), which is the right answer
   * for a socket that died mid-send and the WRONG one for "the invoice was paid
   * two minutes ago". Those come back as an effect whose `verifyOutcome` reports
   * `failed`, so the command terminalizes `Failed` with a stated reason and the
   * item is Blocked rather than left ambiguous forever.
   */
  async execute(ctx: InboxRemoteExecuteContext<SendDunningArgs>): Promise<InboxEffectResult> {
    const sendId = inboxSendId(ctx.commandId);

    // Re-derive ONE LAST TIME, in its own read transaction, as close to the send
    // as a transaction can get. This is the authority; the precondition was the
    // clean-receipt path.
    const plan = await withOrg(ctx.orgId, (tx) =>
      prepareArDunning(tx, ctx.orgId, ctx.item, ctx.now)
    );
    if (isArDunningRefusal(plan)) {
      return failed(sendId, "not_sendable", plan.reason, ctx);
    }

    // ── THE ATTEMPT CLAIM. The `Processing` ledger row is durable BEFORE any
    //    byte can leave the process. First link of the evidence chain.
    let claim;
    try {
      claim = await claimGmailSend({
        orgId: ctx.orgId,
        userId: plan.authorizedByUserId,
        connectionId: plan.connectionId,
        requestId: inboxSendRequestId(ctx.commandId),
        payloadHash: plan.payloadHash,
        mode: "New",
      });
    } catch (e) {
      // We cannot know whether the claim row exists (a pooler drop on the
      // create's commit ACK looks identical to a refusal). Assert NOTHING: an
      // `unknown` dispatch outcome sends the executor down `settleUnknown`,
      // which never retries and never fabricates.
      captureError(e, {
        scope: "inbox.ar.dunning.claim",
        extra: { orgId: ctx.orgId, commandId: ctx.commandId },
      });
      return unknownOutcome(sendId, plan, "claim_threw", null, ctx);
    }

    if (claim.kind === "sent") {
      // REPLAY. The ledger already holds Gmail's own ids for this exact
      // (connection, user, requestId, payloadHash). No network call, ever.
      return accepted(sendId, plan, claim.attemptId, claim.gmailMessageId, claim.gmailThreadId, ctx);
    }
    if (claim.kind === "unknown") {
      return unknownOutcome(sendId, plan, "claim_ambiguous", null, ctx);
    }
    if (claim.kind === "conflict") {
      // A row exists on our key with DIFFERENT content — the message drifted
      // between the decision and the send. Corrupt state, never a retry.
      return failed(
        sendId,
        "payload_conflict",
        "the send ledger holds a different message on this request id",
        ctx,
        plan
      );
    }

    const attemptId = claim.attemptId;
    try {
      // THE ONLY FAKEABLE POINT IN THIS HANDLER (./ar-dunning-transport.ts).
      // Everything above and below it is the real path in the DB suite.
      const sent = await dunningTransport()({
        orgId: ctx.orgId,
        connectionId: plan.connectionId,
        to: plan.toEmail,
        subject: plan.subject,
        body: plan.body,
      });
      await finishAttemptSafely(ctx.orgId, attemptId, "Sent", sent.id, sent.threadId);
      return accepted(sendId, plan, attemptId, sent.id, sent.threadId, ctx);
    } catch (e) {
      // `classifyArSendFailure` is the ONE place a Gmail throw becomes
      // failed-vs-unknown, and it is deliberately reused rather than re-judged:
      // only a 429 that GOOGLE ITSELF wrote (a machine-readable rate-limit
      // reason in the response body) is a provable non-send. Everything else
      // stays ambiguous.
      const { outcome, errorCode } = classifyArSendFailure(e);
      await finishAttemptSafely(ctx.orgId, attemptId, outcome === "unknown" ? "Unknown" : "Failed");
      captureError(e, {
        scope: "inbox.ar.dunning.send",
        extra: { orgId: ctx.orgId, commandId: ctx.commandId, errorCode, outcome },
      });
      return outcome === "unknown"
        ? unknownOutcome(sendId, plan, errorCode, attemptId, ctx)
        : failed(sendId, errorCode, `the send failed before Gmail accepted it (${errorCode})`, ctx, plan, attemptId);
    }
  },

  /**
   * THE PROVIDER READ-BACK, outside every transaction.
   *
   * It reads the `GmailSendAttempt` ledger row rather than calling Gmail a
   * second time, and that is not a shortcut: `sendGmailMessage` only resolves
   * when the response body parsed to a non-empty `id` AND `threadId`, so the ids
   * on that row ARE Gmail's own answer, already persisted. Re-querying Gmail
   * would ask the same question of the same authority and could itself fail,
   * turning a known-good send into an `unknown`.
   *
   * `unknown` is a first-class answer and the ONLY honest one when the ledger
   * cannot say.
   */
  async verifyOutcome(ctx): Promise<InboxVerifiedOutcome> {
    const stated = ctx.effect.summary.dispatchOutcome;
    if (stated === "failed") return "failed";
    if (stated === "unknown") return "unknown";

    const attemptId = ctx.effect.providerAttemptRef;
    if (typeof attemptId !== "string" || attemptId.length === 0) return "unknown";
    const row = await withOrg(ctx.orgId, (tx) =>
      tx.gmailSendAttempt.findFirst({
        where: { orgId: ctx.orgId, id: attemptId },
        select: { status: true, gmailMessageId: true, gmailThreadId: true },
      })
    );
    if (row === null) return "unknown";
    if (row.status === "Sent" && row.gmailMessageId && row.gmailThreadId) return "sent";
    if (row.status === "Failed") return "failed";
    return "unknown";
  },

  /**
   * SEND HISTORY, written INSIDE the settle transaction so a lost settle CAS
   * rolls it back with everything else.
   *
   * One row per covered invoice, all sharing the one pinned `sendId` (so the
   * blast cap counts this as ONE email), each carrying ITS OWN
   * `perInvoiceLevel`. `outcome: "accepted"` is written ONLY on the verified
   * path and only with both provider ids — the `DunningEvent_accepted_evidence_check`
   * database CHECK rejects the row outright otherwise, which is the third and
   * last layer keeping that word honest.
   */
  async recordOutcome(tx: Prisma.TransactionClient, ctx): Promise<void> {
    const summary = ctx.effect.summary;
    const customerId = summary.customerId;
    const covered = coveredFromSummary(summary.coveredInvoices);
    if (typeof customerId !== "string" || covered.length === 0) {
      // Nothing to attribute the send to. Reported, never a silent skip: a send
      // that reached a broker with no ladder trace is invisible history.
      captureError(new Error("inbox dunning effect carried no covered invoices"), {
        scope: "inbox.ar.dunning.record",
        extra: { commandId: ctx.commandId, orgId: ctx.orgId },
      });
      return;
    }

    // THREE-WAY, and the middle value is the one that was missing.
    //
    // `unknown` is a legal `DunningEvent.outcome` (the database CHECK lists it)
    // and it is in `OUTCOMES_POSSIBLY_REACHING_BROKER` — so it starts the 4-day
    // cooldown and spends a blast-cap slot WITHOUT ratcheting the ladder. That
    // is exactly right for "this email may have reached the customer": it
    // suppresses a duplicate chase without claiming a rung was climbed.
    //
    // Collapsing it into `failed` (the pre-panel shape wrote nothing at all,
    // which is worse still) tells the proposer nothing happened, and the broker
    // gets dunned twice for one delivered email.
    const outcome: "accepted" | "unknown" | "failed" =
      ctx.verified === "sent" ? "accepted" : ctx.verified === "unknown" ? "unknown" : "failed";
    const accepted = outcome === "accepted";
    const reasoning =
      outcome === "accepted"
        ? "accepted by Gmail."
        : outcome === "unknown"
          ? `outcome NOT established (${String(summary.errorCode ?? "unknown")}) — the message may or ` +
            `may not have gone out, and it will NOT be re-sent.`
          : `not sent (${String(summary.errorCode ?? "unknown")}).`;

    for (const invoice of covered) {
      await tx.dunningEvent.create({
        data: {
          orgId: ctx.orgId,
          financialsId: invoice.financialsId,
          customerId,
          level: invoice.perInvoiceLevel,
          channel: "email",
          toEmail: typeof summary.toEmail === "string" ? summary.toEmail : null,
          outcome,
          agentReasoning: `Level-${summary.level} dunning from the Agent Inbox — ${reasoning}`,
          sendId: typeof summary.sendId === "string" ? summary.sendId : ctx.commandId,
          // AR sends through Gmail, whose `id` is NOT an RFC822 Message-ID;
          // conflating the two namespaces would be a fresh C-1.
          messageId: null,
          sendAttemptId: typeof summary.attemptId === "string" ? summary.attemptId : null,
          // The provider ids ride ONLY on `accepted`. The database CHECK
          // (`DunningEvent_accepted_evidence_check`) rejects an accepted email
          // row without both, and an `unknown` row must not carry ids it does
          // not have.
          gmailMessageId: accepted && typeof summary.gmailMessageId === "string" ? summary.gmailMessageId : null,
          gmailThreadId: accepted && typeof summary.gmailThreadId === "string" ? summary.gmailThreadId : null,
          errorCode: accepted ? null : (typeof summary.errorCode === "string" ? summary.errorCode : "send_error"),
        },
      });
    }
  },

  /**
   * OBSERVE: count the `DunningEvent` rows that carry this send's own `sendId`.
   *
   * `changed` requires the count to equal the covered-invoice count exactly. A
   * partial fan-out is not a successful send — the per-invoice ladder history
   * some invoices did not get is the history the next run reads.
   */
  async observe(tx, orgId, _item, record): Promise<InboxObservation> {
    const sendId = record.summary.sendId;
    const expected = coveredFromSummary(record.summary.coveredInvoices).length;
    const events =
      typeof sendId === "string"
        ? await tx.dunningEvent.count({ where: { orgId, sendId, outcome: "accepted" } })
        : 0;
    const changed = expected > 0 && events === expected;
    return {
      changed,
      itemState: "Resolved",
      outcomeCode: changed ? "dunning_sent" : "dunning_send_not_observed",
      outcomeRef: typeof sendId === "string" ? sendId : null,
      observedState: { sendId: typeof sendId === "string" ? sendId : null, events, expected },
      reason: changed
        ? "one accepted dunning event was read back for every covered invoice"
        : `${events} accepted dunning events were read back for ${expected} covered invoices`,
    };
  },
};

// ---------------------------------------------------------------------------
// Effect shapes
// ---------------------------------------------------------------------------

/**
 * The covered invoices ride in the summary as a COMPACT STRING, not an array:
 * `resultJson` is a FLAT SCALAR MAP by law (`INBOX_RESULT_MAX_BYTES`, and the
 * validator refuses nesting), and a refused summary leaves the recovery
 * `observe()` blind. `id:level` pairs, comma-separated, parse back losslessly.
 */
function encodeCovered(
  covered: readonly { financialsId: string; perInvoiceLevel: number }[]
): string {
  return covered.map((c) => `${c.financialsId}:${c.perInvoiceLevel}`).join(",");
}

function coveredFromSummary(
  value: unknown
): { financialsId: string; perInvoiceLevel: number }[] {
  if (typeof value !== "string" || value.length === 0) return [];
  const out: { financialsId: string; perInvoiceLevel: number }[] = [];
  for (const pair of value.split(",")) {
    const at = pair.lastIndexOf(":");
    if (at <= 0) continue;
    const level = Number.parseInt(pair.slice(at + 1), 10);
    if (!Number.isInteger(level)) continue;
    out.push({ financialsId: pair.slice(0, at), perInvoiceLevel: level });
  }
  return out;
}

function baseSummary(sendId: string, plan: ArDunningPlan | null, ctx: { item: { customerId: string | null } }) {
  return {
    sendId,
    customerId: plan?.customerId ?? ctx.item.customerId,
    toEmail: plan?.toEmail ?? null,
    level: plan?.level ?? null,
    invoiceCount: plan?.coveredInvoices.length ?? 0,
    totalCents: plan?.totalCents ?? null,
    coveredInvoices: plan === null ? "" : encodeCovered(plan.coveredInvoices),
    // The authorization this send ran under, frozen into the receipt. NULL
    // when the plan could not be built at all (nothing was authorized because
    // nothing was attempted) — never a placeholder.
    connectionId: plan?.connectionId ?? null,
    authorizedByUserId: plan?.authorizedByUserId ?? null,
    authorizationVersion: plan?.authorizationVersion ?? null,
  };
}

function accepted(
  sendId: string,
  plan: ArDunningPlan,
  attemptId: string,
  gmailMessageId: string,
  gmailThreadId: string,
  ctx: InboxRemoteExecuteContext<SendDunningArgs>
): InboxEffectResult {
  return {
    effectRef: sendId,
    providerAttemptRef: attemptId,
    summary: {
      ...baseSummary(sendId, plan, ctx),
      attemptId,
      gmailMessageId,
      gmailThreadId,
      dispatchOutcome: "accepted",
      errorCode: null,
    },
  };
}

function failed(
  sendId: string,
  errorCode: string,
  reason: string,
  ctx: InboxRemoteExecuteContext<SendDunningArgs>,
  plan: ArDunningPlan | null = null,
  attemptId: string | null = null
): InboxEffectResult {
  return {
    effectRef: null,
    providerAttemptRef: attemptId,
    summary: {
      ...baseSummary(sendId, plan, ctx),
      attemptId,
      gmailMessageId: null,
      gmailThreadId: null,
      dispatchOutcome: "failed",
      // THE RAW CODE, not a sentence. It is copied verbatim onto
      // `DunningEvent.errorCode`, which is a machine-readable column a later
      // query groups by — a composite "code: prose" string makes every one of
      // those groups a singleton. The human sentence rides the executor's own
      // `reason` on the receipt.
      errorCode,
      failureReason: reason,
    },
  };
}

function unknownOutcome(
  sendId: string,
  plan: ArDunningPlan | null,
  errorCode: string,
  attemptId: string | null,
  ctx: InboxRemoteExecuteContext<SendDunningArgs>
): InboxEffectResult {
  return {
    effectRef: null,
    providerAttemptRef: attemptId,
    summary: {
      ...baseSummary(sendId, plan, ctx),
      attemptId,
      gmailMessageId: null,
      gmailThreadId: null,
      dispatchOutcome: "unknown",
      errorCode,
    },
  };
}

/** A ledger-write failure must NEVER mask the real send result (the
 *  `api/gmail/send/route.ts` pattern). If this throws, the attempt stays
 *  `Processing` and the read-back reports `unknown` — conservative, never a claim. */
async function finishAttemptSafely(
  orgId: string,
  attemptId: string,
  status: "Sent" | "Unknown" | "Failed",
  gmailMessageId?: string,
  gmailThreadId?: string
): Promise<void> {
  try {
    await finishGmailSendAttempt({ orgId, attemptId, status, gmailMessageId, gmailThreadId });
  } catch (error) {
    captureError(error, {
      scope: "inbox.ar.dunning.ledger",
      extra: { orgId, attemptId, status },
    });
  }
}
