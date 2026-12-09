/**
 * `recon.classify_not_billing` — a human, audited answer to an unmatched item
 * that does not belong in Billing.
 *
 * This is deliberately NOT an AI auto-close. The evidence must still be
 * unmatched and unbooked inside the effect transaction, an owner/admin must
 * provide a written reason, and the card resolves only after a later
 * transaction reads `PaymentEvidence.status = not_billing` back from the
 * committed row. No Financials field and no cents value is written.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import { logActionCritical } from "@/lib/audit-critical";
import { EVIDENCE_STATUS } from "@/lib/recon-agent/constants";
import type { classifyNotBillingArgsSchema } from "../catalog";
import type {
  InboxEffectRecord,
  InboxLocalExecuteContext,
  InboxLocalHandler,
  InboxObservation,
  InboxPreconditionResult,
} from "../handler-contract";
import type { InboxItemRow } from "../../command-rows";
import {
  assertEffectAffectedOneRow,
  baseItemPrecondition,
  itemExposure,
} from "./common";
import { loadReconEvidence } from "./recon-common";

type ClassifyNotBillingArgs = z.infer<typeof classifyNotBillingArgsSchema>;

async function classifyNotBillingPrecondition(
  tx: Prisma.TransactionClient,
  orgId: string,
  item: InboxItemRow
): Promise<InboxPreconditionResult> {
  const base = await baseItemPrecondition(tx, orgId, item);
  if (base.outcome !== "fresh") return base;

  const evidence = await loadReconEvidence(tx, orgId, item);
  if (evidence === null) {
    return { outcome: "gone", reason: "the payment evidence this card judges no longer exists" };
  }
  if (evidence.matchedFinancialsId !== null) {
    return {
      outcome: "stale",
      reason: "this evidence now points to an invoice and cannot be classified as unrelated",
    };
  }
  if (evidence.status !== EVIDENCE_STATUS.unmatched) {
    return {
      outcome: "stale",
      reason: `this evidence is now "${evidence.status}", not an unmatched Billing exception`,
    };
  }
  return {
    outcome: "fresh",
    reason: "the evidence is still unmatched, unbooked, and eligible for human classification",
  };
}

export const classifyNotBillingHandler: InboxLocalHandler<ClassifyNotBillingArgs> = {
  actionId: "recon.classify_not_billing",
  effectClass: "local",
  summaryKeys: ["evidenceId", "status", "classificationReason"],
  exposure: itemExposure,
  preconditions: (tx, orgId, item) => classifyNotBillingPrecondition(tx, orgId, item),

  async execute(ctx: InboxLocalExecuteContext<ClassifyNotBillingArgs>) {
    const evidence = await loadReconEvidence(ctx.tx, ctx.orgId, ctx.item);
    if (evidence === null) {
      throw new Error("recon.classify_not_billing: payment evidence disappeared after precondition");
    }
    const updated = await ctx.tx.paymentEvidence.updateMany({
      where: {
        orgId: ctx.orgId,
        id: evidence.id,
        status: EVIDENCE_STATUS.unmatched,
        matchedFinancialsId: null,
      },
      data: { status: EVIDENCE_STATUS.notBilling },
    });
    assertEffectAffectedOneRow(updated.count, {
      actionId: "recon.classify_not_billing",
      itemId: ctx.item.id,
    });
    await logActionCritical(
      {
        orgId: ctx.orgId,
        userId: ctx.actor.userId,
        email: ctx.actor.email,
        role: ctx.actor.role,
      },
      {
        action: "inbox.recon.classified_not_billing",
        entityType: "PaymentEvidence",
        entityId: evidence.id,
        changes: {
          before: {
            status: evidence.status,
            matchedFinancialsId: evidence.matchedFinancialsId,
          },
          after: {
            status: EVIDENCE_STATUS.notBilling,
            matchedFinancialsId: null,
            reason: ctx.args.reason,
          },
        },
      },
      ctx.tx
    );
    return {
      effectRef: evidence.id,
      summary: {
        evidenceId: evidence.id,
        status: EVIDENCE_STATUS.notBilling,
        classificationReason: ctx.args.reason,
      },
    };
  },

  async observe(
    tx: Prisma.TransactionClient,
    orgId: string,
    _item: InboxItemRow,
    record: InboxEffectRecord
  ): Promise<InboxObservation> {
    const evidenceId = record.summary.evidenceId;
    const evidence =
      typeof evidenceId === "string"
        ? await tx.paymentEvidence.findFirst({
            where: { orgId, id: evidenceId },
            select: { id: true, status: true, matchedFinancialsId: true },
          })
        : null;
    const changed =
      evidence !== null &&
      evidence.status === EVIDENCE_STATUS.notBilling &&
      evidence.matchedFinancialsId === null;
    return {
      changed,
      itemState: "Resolved",
      outcomeCode: changed ? "classified_not_billing" : "not_billing_not_observed",
      outcomeRef: evidence?.id ?? null,
      observedState: {
        evidenceId: evidence?.id ?? null,
        status: evidence?.status ?? null,
        matchedFinancialsId: evidence?.matchedFinancialsId ?? null,
      },
      reason: changed
        ? "the committed evidence row was read back as unrelated to Billing"
        : "the evidence row was not read back as unrelated to Billing",
    };
  },
};

export { classifyNotBillingPrecondition };
