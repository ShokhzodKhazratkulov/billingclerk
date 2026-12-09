import "server-only";
import type { MobileContext } from "@/lib/mobile/context";
import type { Db } from "@/lib/pti-db";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { PTI_INSPECTION_DETAIL_SELECT, projectPtiInspectionDetail } from "@/lib/pti-projection";

/** A COMMIT acknowledgement can be lost after the row and evidence commit. */
export async function recoverPtiSubmit(
  actor: MobileContext,
  clientMutationId: string,
  tx: Db,
) {
  if (!actor.driverId) return null;
  // Wait for the original transaction's outcome before declaring its keys
  // unreferenced; a concurrent read alone can miss a still-committing row.
  await takeAdvisoryXactLock(tx, `${actor.orgId}:pti:${clientMutationId}`);
  const row = await tx.ptiInspection.findFirst({
    where: { orgId: actor.orgId, driverId: actor.driverId, clientMutationId },
    select: {
      ...PTI_INSPECTION_DETAIL_SELECT,
      signatureKey: true,
      photos: { select: { id: true, fileKey: true, clientMutationId: true } },
    },
  });
  if (!row) return null;
  return {
    inspection: projectPtiInspectionDetail(row),
    referencedKeys: new Set([row.signatureKey, ...row.photos.map((photo) => photo.fileKey)]),
    photoReceipts: row.photos.flatMap((photo) => photo.clientMutationId
      ? [{ id: photo.id, clientMutationId: photo.clientMutationId }] : []),
  };
}
