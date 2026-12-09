/**
 * PTI evidence-photo attach — mirrors addInspectionPhoto's shape
 * (src/lib/inspection.ts): advisory lock on the replay key, findFirst on
 * clientMutationId, then create. fileKey is server-minted by the calling
 * route (putDocument into the "pti" namespace) — never a client value
 * (audit #1). Unlike eBOL's phase-signed guard, a PTI has no pre-sign state
 * machine (one-shot submission); the only write-window guard is "not
 * Voided".
 */
import "server-only";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import type { MobileContext } from "@/lib/mobile/context";
import type { Db } from "@/lib/pti-db";
import { logAction } from "@/lib/audit";
import { PTI_PHOTO_CAP } from "@/lib/pti-evidence-limits";

/** Generous ceiling above a full ~50-item grid's worth of evidence shots —
 *  server-enforced (the client badge, if any, is UX only). */
export { PTI_PHOTO_CAP } from "@/lib/pti-evidence-limits";

export type AddPtiPhotoResult =
  | { ok: true; photo: { id: string; sectionKey: string | null; itemKey: string | null }; replayed?: true }
  | { ok: false; reason: "not_found" | "voided" | "cap" | "idempotency_collision" };

export async function addPtiPhoto(
  actor: MobileContext,
  input: {
    inspectionId: string;
    sectionKey: string | null;
    itemKey: string | null;
    clientMutationId: string | null;
    fileKey: string;
  },
  tx: Db
): Promise<AddPtiPhotoResult> {
  if (!actor.driverId) return { ok: false, reason: "not_found" };

  // Ownership FIRST, before any replay lookup: a driver may only touch their
  // OWN inspection (row scope — same discipline as submitDriverExpense's
  // own-load check). Replay-before-ownership made the idempotency lookup a
  // same-org existence/metadata oracle (review #328 F6).
  const inspection = await tx.ptiInspection.findFirst({
    where: { id: input.inspectionId, orgId: actor.orgId, driverId: actor.driverId },
    select: { status: true },
  });
  if (!inspection) return { ok: false, reason: "not_found" };
  if (inspection.status === "Voided") return { ok: false, reason: "voided" };

  if (input.clientMutationId) {
    await takeAdvisoryXactLock(
      tx,
      `${actor.orgId}:pti-photo:${input.inspectionId}:${input.clientMutationId}`
    );
    const replay = await tx.ptiPhoto.findFirst({
      where: {
        orgId: actor.orgId,
        inspectionId: input.inspectionId,
        clientMutationId: input.clientMutationId,
      },
      select: { id: true, sectionKey: true, itemKey: true },
    });
    if (replay) {
      const samePayload =
        replay.sectionKey === input.sectionKey && replay.itemKey === input.itemKey;
      return samePayload
        ? { ok: true, photo: replay, replayed: true }
        : { ok: false, reason: "idempotency_collision" };
    }
  }

  const count = await tx.ptiPhoto.count({
    where: { orgId: actor.orgId, inspectionId: input.inspectionId },
  });
  if (count >= PTI_PHOTO_CAP) return { ok: false, reason: "cap" };

  const photo = await tx.ptiPhoto.create({
    data: {
      orgId: actor.orgId,
      inspectionId: input.inspectionId,
      sectionKey: input.sectionKey,
      itemKey: input.itemKey,
      fileKey: input.fileKey,
      clientMutationId: input.clientMutationId,
    },
    select: { id: true, sectionKey: true, itemKey: true },
  });
  await logAction(
    actor,
    {
      action: "pti.photo.attach",
      entityType: "PtiInspection",
      entityId: input.inspectionId,
      changes: {
        after: {
          photoId: photo.id,
          sectionKey: input.sectionKey,
          itemKey: input.itemKey,
        },
      },
      route: "POST /api/mobile/v1/pti/photo",
    },
    tx
  );
  return { ok: true, photo };
}
