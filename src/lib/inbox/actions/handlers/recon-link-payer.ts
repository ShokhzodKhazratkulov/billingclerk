/**
 * `recon.link_payer_and_rematch` — TEACH THE PAYER, THEN RE-MATCH IN THE SAME
 * TRANSACTION.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * THE ONE THING THIS CHANGES ABOUT THE LEGACY BEHAVIOUR
 * ────────────────────────────────────────────────────────────────────────────
 * `recon-agent/decide.ts`'s `link_payer` writes the alias and then EXPIRES the
 * card, "so the next sweep re-derives the evidence with the payer resolved".
 * That is correct and it is also the whole problem: the operator clicks, the
 * card vanishes, and whether the click actually achieved anything is a question
 * answered by a cron, later, somewhere else. If the alias resolved nothing, the
 * card comes back — or, in the corpus that motivated this rebuild, it aged out
 * unseen and nobody ever learned the teach had failed.
 *
 * Here the re-match runs **in the same transaction as the alias write**, and the
 * item settles from THAT observation. `computeMatchesInTx` re-resolves the payer
 * namespace from live rows on every call (`run.ts` → `loadPayerResolution`), so
 * an alias inserted three statements earlier in this transaction is visible to
 * it. The operator therefore learns, in the same click, one of exactly two
 * facts: the ambiguity is gone (and the card resolves now), or it is not (and
 * the card stays visible with the reason). No expire-and-wait.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHAT IT STILL DOES NOT DO
 * ────────────────────────────────────────────────────────────────────────────
 * **It moves no money**, exactly as before: "teaching an alias must never be
 * reachable from a card that can book". An alias affects MATCHING ONLY — which
 * card gets cut, and with what confidence. If the re-match now says
 * `recon_mark_paid`, this action does NOT book it; it says so, and the booking
 * remains a separate, separately-authorized human decision.
 *
 * THE PAYER KEY IS SERVER-DERIVED. It is `normalizePayerName(evidence.payerLabel)`
 * — the evidence row's own payer string, through the same transform the matcher
 * uses. It is never taken from the request: a client-chosen key could teach an
 * alias for a payer this card does not concern, which is the storage-pointer
 * IDOR shape with the matcher as its target.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import { logAction } from "@/lib/audit";
import { normalizePayerName } from "@/lib/recon-agent/normalize";
import { lockAndValidatePayerLinkTarget, linkPayerAlias } from "@/lib/recon-agent/link-payer";
import type { linkPayerArgsSchema } from "../catalog";
import type {
  InboxLocalExecuteContext,
  InboxLocalHandler,
  InboxObservation,
  InboxPreconditionResult,
} from "../handler-contract";
import type { InboxItemRow } from "../../command-rows";
import { baseItemPrecondition, itemExposure } from "./common";
import { deriveReconLiveMatch, loadReconEvidence } from "./recon-common";

type LinkPayerArgs = z.infer<typeof linkPayerArgsSchema>;

/** A refusal raised inside the effect transaction; rolls everything back. */
class LinkPayerRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LinkPayerRefusal";
  }
}

/**
 * WHICH CUSTOMER THIS PAYER IS — resolved server-side, in one place, and
 * CONFIRMED to exist in this tenant before anything is written (C-2 + C-6).
 *
 * Precedence: the operator's explicit choice, then the card's own denormalised
 * `customerId` (which the producer copied off the evidence row's intake-time
 * snapshot). Neither is trusted as an existence claim — both are re-read.
 */
async function resolveTargetCustomerId(
  tx: Prisma.TransactionClient,
  orgId: string,
  item: InboxItemRow,
  args: LinkPayerArgs
): Promise<string | null> {
  const chosen = args.customerId?.trim();
  const candidate = chosen !== undefined && chosen.length > 0 ? chosen : item.customerId;
  if (candidate === null || candidate.length === 0) return null;
  const customer = await tx.customer.findFirst({
    where: { orgId, id: candidate },
    select: { id: true },
  });
  return customer?.id ?? null;
}

export const linkPayerAndRematchHandler: InboxLocalHandler<LinkPayerArgs> = {
  actionId: "recon.link_payer_and_rematch",
  effectClass: "local",
  summaryKeys: [
    "evidenceId",
    "customerId",
    "payerKey",
    "aliasOutcome",
    "rematchedActionType",
    "rematchedFinancialsId",
  ],
  exposure: itemExposure,

  async preconditions(tx, orgId, item, args): Promise<InboxPreconditionResult> {
    const base = await baseItemPrecondition(tx, orgId, item);
    if (base.outcome !== "fresh") return base;

    const evidence = await loadReconEvidence(tx, orgId, item);
    if (evidence === null) {
      return { outcome: "gone", reason: "the payment evidence this card judges no longer exists" };
    }
    if (normalizePayerName(evidence.payerLabel) === "") {
      // Nothing to key an alias on. `stale` rather than `gone`: the evidence row
      // is there, it simply carries no learnable payer string, and that is a
      // finding a human should see on the card rather than a silent no-op.
      return {
        outcome: "stale",
        reason: "the evidence carries no payer name that can be normalized into an alias key",
      };
    }
    const target = await resolveTargetCustomerId(tx, orgId, item, args as LinkPayerArgs);
    if (target === null) {
      return {
        outcome: "stale",
        reason: "no customer in this organization was named for this payer",
      };
    }

    const live = await deriveReconLiveMatch(tx, orgId, evidence.id);
    if (live === null) {
      return { outcome: "stale", reason: "the live matcher produced no result for this evidence" };
    }
    if (live.actionType !== item.kind) {
      return {
        outcome: "stale",
        reason: `the match re-derived as "${live.actionType}", not "${item.kind}"`,
      };
    }
    return { outcome: "fresh", reason: "the payer is still unresolved and a target customer exists" };
  },

  async execute(ctx: InboxLocalExecuteContext<LinkPayerArgs>) {
    const evidence = await loadReconEvidence(ctx.tx, ctx.orgId, ctx.item);
    if (evidence === null) {
      throw new LinkPayerRefusal("recon.link_payer_and_rematch: the evidence vanished before the write");
    }
    const payerKey = normalizePayerName(evidence.payerLabel);
    if (payerKey === "") {
      throw new LinkPayerRefusal("recon.link_payer_and_rematch: the payer label normalizes to nothing");
    }
    const customerId = await resolveTargetCustomerId(ctx.tx, ctx.orgId, ctx.item, ctx.args);
    if (customerId === null) {
      throw new LinkPayerRefusal(
        "recon.link_payer_and_rematch: no customer in this organization was named for this payer"
      );
    }
    // Take the namespace lock and RE-CONFIRM the target under it: a customer
    // DELETE that began after the read above would otherwise reach the insert as
    // an opaque foreign-key 23503.
    if (!(await lockAndValidatePayerLinkTarget(ctx.tx, ctx.orgId, customerId))) {
      throw new LinkPayerRefusal(
        "recon.link_payer_and_rematch: the target customer disappeared under the namespace lock"
      );
    }

    // THE TEACH. `linkPayerAlias` reports the EFFECTIVE resolver winner, not
    // merely the table row: a customer whose own normalized name already owns
    // this key beats every alias, so a `conflict` names the incumbent and this
    // handler must report THAT rather than the write it wanted.
    const outcome = await linkPayerAlias(ctx.tx, ctx.orgId, { customerId, payerKey }, ctx.actor.userId);
    const effectiveCustomerId =
      outcome.result === "conflict" ? outcome.existingCustomerId : customerId;

    // Heal the evidence row's intake-time payer snapshot to the effective owner.
    // It is display/audit provenance and NEVER match authority (the schema
    // comment is explicit: every sweep re-resolves through the live namespace),
    // which is exactly why writing it here cannot change what the re-match below
    // decides.
    await ctx.tx.paymentEvidence.updateMany({
      where: { orgId: ctx.orgId, id: evidence.id },
      data: { customerId: effectiveCustomerId },
    });

    // THE RE-MATCH, in this same transaction, AFTER the alias exists.
    const rematched = await deriveReconLiveMatch(ctx.tx, ctx.orgId, evidence.id);

    await logAction(
      {
        orgId: ctx.orgId,
        userId: ctx.actor.userId,
        email: ctx.actor.email,
        role: ctx.actor.role,
      },
      {
        action: "inbox.recon.payer_linked",
        entityType: "PaymentEvidence",
        entityId: evidence.id,
        changes: {
          after: {
            payerKey,
            customerId: effectiveCustomerId,
            ...(outcome.result === "conflict" ? { requestedCustomerId: customerId } : {}),
            alias: outcome.result,
            rematchedActionType: rematched?.actionType ?? null,
            inboxItemId: ctx.item.id,
          },
        },
      },
      ctx.tx
    );

    return {
      // The alias's KEY is the domain-side receipt: `CustomerPayerAlias` has no
      // stable id the caller knows in advance, and `(orgId, normalizedKey)` is
      // the unique that actually identifies the row.
      effectRef: payerKey,
      summary: {
        evidenceId: evidence.id,
        customerId: effectiveCustomerId,
        payerKey,
        aliasOutcome: outcome.result,
        rematchedActionType: rematched?.actionType ?? null,
        rematchedFinancialsId: rematched?.result.matchedFinancialsId ?? null,
      },
    };
  },

  async observe(tx, orgId, item, record): Promise<InboxObservation> {
    const payerKey = record.summary.payerKey;
    const expectedCustomerId = record.summary.customerId;
    const alias =
      typeof payerKey === "string"
        ? await tx.customerPayerAlias.findFirst({
            where: { orgId, normalizedKey: payerKey },
            select: { customerId: true },
          })
        : null;

    // CONFIRMED means the namespace now maps this payer key to the customer this
    // effect recorded. A `conflict` outcome recorded the INCUMBENT, so this same
    // equality is the right check for it too — the observation asks "does the
    // world agree with what I wrote down", not "did I get my way".
    const changed = alias !== null && alias.customerId === expectedCustomerId;

    // WHETHER THE ITEM IS DONE is a different question from whether the alias
    // landed, and it is answered by the RE-MATCH this effect already committed
    // and stored. Read from the record — never re-derived here — so the
    // reconciler, in another process, reaches the identical verdict.
    const rematched = record.summary.rematchedActionType;
    const stillAmbiguous = rematched === null || rematched === item.kind;

    return {
      changed,
      // Resolved ONLY when the ambiguity actually cleared. Otherwise the card
      // stays visible as Blocked with a stated reason: the teach committed and
      // did not help, which is a finding, not a success.
      itemState: stillAmbiguous ? "Blocked" : "Resolved",
      outcomeCode: changed
        ? stillAmbiguous
          ? "payer_linked_still_ambiguous"
          : "payer_linked_rematched"
        : "payer_link_not_observed",
      outcomeRef: typeof payerKey === "string" ? payerKey : null,
      observedState: {
        payerKey: typeof payerKey === "string" ? payerKey : null,
        aliasCustomerId: alias?.customerId ?? null,
        rematchedActionType: typeof rematched === "string" ? rematched : null,
      },
      reason: changed
        ? stillAmbiguous
          ? "the alias was read back, but the evidence still re-matches as ambiguous"
          : "the alias was read back and the evidence re-matched to a single load"
        : "the payer namespace does not map this key to the customer this action recorded",
    };
  },
};
