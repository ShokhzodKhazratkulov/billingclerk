import "server-only";
import { randomUUID } from "node:crypto";
import { logActionCritical } from "@/lib/audit-critical";
import type { MobileContext } from "@/lib/mobile/context";
import type { MobilePtiInspection } from "@/lib/mobile/pti-contract";
import type { Db } from "@/lib/pti-db";
import { recoverPtiSubmit } from "@/lib/pti-submit-recovery";

export type PtiReopenResult =
  | { ok: true; inspection: MobilePtiInspection; replacementClientMutationId: null; photos: { id: string; clientMutationId: string }[] }
  | { ok: true; inspection: null; replacementClientMutationId: string; photos: [] }
  | { ok: false; reason: "no_driver_profile" };

/** Caller holds the org + submit-ID advisory lock, shared with all writers. */
export function findPtiSubmissionFence(orgId: string, driverId: string, clientMutationId: string, tx: Db) {
  return tx.ptiSubmissionFence.findUnique({
    where: { orgId_driverId_clientMutationId: { orgId, driverId, clientMutationId } },
    select: { replacementClientMutationId: true },
  });
}

/** Atomically choose accepted receipt OR fence the old identity before editing.
 * Merely observing absence is unsafe: a slow earlier upload may submit later. */
export async function reopenPtiSubmission(actor: MobileContext, clientMutationId: string, tx: Db): Promise<PtiReopenResult> {
  if (!actor.driverId) return { ok: false, reason: "no_driver_profile" };
  // Recovery takes the SAME advisory lock as submitPti and keeps it to COMMIT.
  const accepted = await recoverPtiSubmit(actor, clientMutationId, tx);
  if (accepted) return { ok: true, inspection: accepted.inspection, replacementClientMutationId: null, photos: accepted.photoReceipts };
  const existing = await findPtiSubmissionFence(actor.orgId, actor.driverId, clientMutationId, tx);
  if (existing) return { ok: true, inspection: null, replacementClientMutationId: existing.replacementClientMutationId, photos: [] };
  const fence = await tx.ptiSubmissionFence.create({
    data: {
      orgId: actor.orgId,
      driverId: actor.driverId,
      clientMutationId,
      replacementClientMutationId: `pti-${randomUUID()}`,
    },
    select: { id: true, replacementClientMutationId: true },
  });
  await logActionCritical(actor, {
    action: "pti.submission.reopen",
    entityType: "PtiSubmissionFence",
    entityId: fence.id,
    changes: { after: { driverId: actor.driverId, clientMutationId, replacementClientMutationId: fence.replacementClientMutationId } },
    route: "POST /api/mobile/v1/pti/reopen",
  }, tx);
  return { ok: true, inspection: null, replacementClientMutationId: fence.replacementClientMutationId, photos: [] };
}
