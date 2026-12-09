/**
 * eBOL v1 — attaching EVIDENCE to an inspection phase: photos, condition marks,
 * and the two links between them.
 *
 * Split out of inspection.ts at the 600-LOC ratchet. It owns only the attach
 * paths; the phase state machine (sign, void, save, token) stays there. The
 * import runs ONE WAY — inspection.ts re-exports this module and this module
 * imports nothing from it — so there is no module cycle to evaluate in the
 * wrong order.
 *
 * Both add* helpers follow the same shape, and each step is load-bearing:
 *   advisory lock → idempotency replay → phase guard → cap → LINK SCOPE CHECK
 *   → insert → post-insert re-read that throws if a sign landed meanwhile.
 *
 * `addInspectionDamage` takes ONE further step first — `lockInspectionOrder`,
 * the same row lock the sign transition takes — because it is the only evidence
 * write that changes the answer to "does this phase have condition marks", and
 * the signature writes a clean claim conditioned on that answer. The photo path
 * deliberately does NOT take it: a photo does not participate in that
 * invariant, and serializing eight uploads per vehicle on the load's Order row
 * would be a real throughput cost for no correctness gain.
 */
import type { InspectionPhoto } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import {
  canSignPhase,
  INSPECTION_DAMAGE_CAP,
  INSPECTION_PHOTO_CAP,
  type InspectionPhase,
} from "@/lib/inspection-shared";
import {
  PhaseSignedError,
  lockInspectionOrder,
  type Db,
} from "@/lib/inspection-core";

export type AddInspectionPhotoResult =
  | { ok: true; photo: InspectionPhoto; replayed?: true }
  | { ok: false; reason: "conflict" | "cap" | "idempotency_collision" };

/**
 * Attach an uploaded photo to a phase — pre-sign only, capped at
 * INSPECTION_PHOTO_CAP per phase (server-enforced; the client badge is UX).
 * fileKey MUST be server-minted by the calling route (putDocument into the
 * "inspections" namespace) — never a client value (audit #1).
 * Caller runs this inside ONE withOrg tx with the upload.
 */
export async function addInspectionPhoto(
  orgId: string,
  inspectionId: string,
  phase: InspectionPhase,
  file: {
    fileKey: string;
    filename?: string | null;
    caption?: string | null;
    angle?: string | null;
    damageId?: string | null;
    clientMutationId?: string | null;
  },
  tx: Db
): Promise<AddInspectionPhotoResult> {
  if (file.clientMutationId) {
    await takeAdvisoryXactLock(
      tx,
      `${orgId}:${inspectionId}:${phase}:${file.clientMutationId}`
    );
    const replay = await tx.inspectionPhoto.findFirst({
      where: {
        orgId,
        inspectionId,
        phase,
        clientMutationId: file.clientMutationId,
      },
    });
    if (replay) {
      // damageId joins the comparison for the same reason anchorPhotoId does on
      // the damage side: a replay that compared only the angle would hand back
      // the old row while the client believes its close-up link landed. Same
      // single tolerance — a null stored link means the mark was removed after
      // this photo landed, and refusing the retry there strands a photo the
      // server already holds.
      const samePayload =
        replay.angle === (file.angle ?? null) &&
        (replay.damageId === (file.damageId ?? null) || replay.damageId === null);
      return samePayload
        ? { ok: true, photo: replay, replayed: true }
        : { ok: false, reason: "idempotency_collision" };
    }
  }
  const inspection = await tx.loadInspection.findFirst({
    where: { id: inspectionId, orgId },
    select: { status: true },
  });
  if (!inspection || !canSignPhase(inspection.status, phase)) {
    return { ok: false, reason: "conflict" };
  }
  const count = await tx.inspectionPhoto.count({ where: { orgId, inspectionId, phase } });
  if (count >= INSPECTION_PHOTO_CAP) return { ok: false, reason: "cap" };
  // Re-scope the close-up's mark to THIS token's inspection and phase — the
  // mirror of the anchor check in addInspectionDamage.
  if (file.damageId) {
    const mark = await tx.inspectionDamage.findFirst({
      where: { id: file.damageId, orgId, inspectionId, phase },
      select: { id: true },
    });
    if (!mark) return { ok: false, reason: "conflict" };
  }
  const photo = await tx.inspectionPhoto.create({
    data: {
      orgId,
      inspectionId,
      phase,
      fileKey: file.fileKey,
      filename: file.filename ?? null,
      caption: file.caption ?? null,
      // Validated against PHOTO_ANGLES by the route (app-layer, like view/x/y).
      angle: file.angle ?? null,
      damageId: file.damageId ?? null,
      clientMutationId: file.clientMutationId ?? null,
    },
  });
  // Re-read status IN THE SAME tx AFTER the insert (F9): a sign that landed
  // between the guard read above and this insert would otherwise attach
  // evidence to an already-signed phase. If it's no longer signable, throw to
  // roll the whole tx back (the insert is undone) → route 409.
  await assertPhaseStillSignable(orgId, inspectionId, phase, tx);
  return { ok: true, photo };
}

/** Re-read the inspection status and throw PhaseSignedError if `phase` can no
 *  longer be signed — the post-insert half of the F9 evidence-integrity guard. */
async function assertPhaseStillSignable(
  orgId: string,
  inspectionId: string,
  phase: InspectionPhase,
  tx: Db
): Promise<void> {
  const after = await tx.loadInspection.findFirst({
    where: { id: inspectionId, orgId },
    select: { status: true },
  });
  if (!after || !canSignPhase(after.status, phase)) throw new PhaseSignedError();
}

export type AddInspectionDamageResult =
  | {
      ok: true;
      damage: {
        id: string;
        code: string;
        area: string | null;
        note: string | null;
        view: string | null;
        x: number | null;
        y: number | null;
      };
      replayed?: true;
    }
  | { ok: false; reason: "conflict" | "cap" | "idempotency_collision" };

/**
 * Attach a structured damage entry to a phase — pre-sign only, capped at
 * INSPECTION_DAMAGE_CAP per phase (server-enforced). Mirrors addInspectionPhoto:
 * guard read → cap → insert → post-insert re-read (throws PhaseSignedError on a
 * concurrent sign so the tx rolls back). Caller runs this inside one withOrg tx.
 *
 * view/x/y (S4 car-frame marker) are additive/optional — the zod schema at the
 * route enforces all-three-or-none, so by the time they reach here they are
 * either a coherent trio or all absent; this helper just persists whatever it
 * is handed (undefined → column stays null via the `?? null` below, matching
 * the code/area/note pattern already in place).
 */
export async function addInspectionDamage(
  orgId: string,
  inspectionId: string,
  phase: InspectionPhase,
  entry: {
    code: string;
    area?: string | null;
    note?: string | null;
    view?: string | null;
    x?: number | null;
    y?: number | null;
    anchorPhotoId?: string | null;
    clientMutationId?: string | null;
  },
  tx: Db
): Promise<AddInspectionDamageResult> {
  // FIRST, before every guard read below, and before the idempotency advisory
  // lock so the lock order is the same on both paths (order row, then advisory
  // key; the sign transition takes only the first, so the two can never
  // deadlock against each other).
  //
  // Why a damage write needs the SIGN path's lock: `signPickup` reads
  // `inspectionDamage.count` and then writes `pickupConditionNoDamageAt` in a
  // separate statement. Under READ COMMITTED an insert committing between those
  // two leaves a mark AND a non-null clean claim on the same row — the two
  // things the document promises cannot coexist. `assertPhaseStillSignable`
  // below does not close it: it detects a sign that COMMITTED, and the losing
  // interleaving is one that has not committed yet.
  await lockInspectionOrder(orgId, inspectionId, tx);
  if (entry.clientMutationId) {
    await takeAdvisoryXactLock(
      tx,
      `${orgId}:${inspectionId}:${phase}:${entry.clientMutationId}`
    );
    const replay = await tx.inspectionDamage.findFirst({
      where: {
        orgId,
        inspectionId,
        phase,
        clientMutationId: entry.clientMutationId,
      },
      select: {
        id: true,
        code: true,
        area: true,
        note: true,
        view: true,
        x: true,
        y: true,
        anchorPhotoId: true,
      },
    });
    if (replay) {
      // anchorPhotoId is part of the payload comparison, not merely persisted.
      // Omit it and a retry whose anchor resolved differently returns
      // {ok:true, replayed:true} carrying the OLD anchor: the client records a
      // link to the wrong photo and nothing anywhere errors. A pre-§7 client
      // retrying an old mark compares null === null and is unaffected.
      //
      // One tolerance, and only one: the write LANDED, its ACK was lost, and the
      // anchor photo was deleted before the retry — which nulls this column by
      // design (the photo route unlinks before deleting). The honest client then
      // retries with the anchor it still remembers, the comparison fails on a
      // column the SERVER cleared, and the 409 classifies as blocked, which is
      // terminal for the life of the install. The mark exists, the client can
      // never learn its id, and a queued delete for it stalls every later
      // command including the signature. So when the stored link is null and
      // everything else matches, this is the same observation: answer replayed
      // and echo the row, whose null link tells the client the truth.
      const anchorMatches =
        replay.anchorPhotoId === (entry.anchorPhotoId ?? null) ||
        replay.anchorPhotoId === null;
      const samePayload =
        replay.code === entry.code &&
        replay.area === (entry.area ?? null) &&
        replay.note === (entry.note ?? null) &&
        replay.view === (entry.view ?? null) &&
        replay.x === (entry.x ?? null) &&
        replay.y === (entry.y ?? null) &&
        anchorMatches;
      return samePayload
        ? { ok: true, damage: replay, replayed: true }
        : { ok: false, reason: "idempotency_collision" };
    }
  }
  const inspection = await tx.loadInspection.findFirst({
    where: { id: inspectionId, orgId },
    select: { status: true },
  });
  if (!inspection || !canSignPhase(inspection.status, phase)) {
    return { ok: false, reason: "conflict" };
  }
  const count = await tx.inspectionDamage.count({ where: { orgId, inspectionId, phase } });
  if (count >= INSPECTION_DAMAGE_CAP) return { ok: false, reason: "cap" };
  // Re-scope the anchor to THIS token's inspection and phase. Row scope is not
  // pointer scope: without this the client names any photo id it can guess and
  // the tenant check the row itself passes says nothing about the pointer.
  if (entry.anchorPhotoId) {
    const anchor = await tx.inspectionPhoto.findFirst({
      where: { id: entry.anchorPhotoId, orgId, inspectionId, phase },
      select: { id: true },
    });
    if (!anchor) return { ok: false, reason: "conflict" };
  }
  const damage = await tx.inspectionDamage.create({
    data: {
      orgId,
      inspectionId,
      phase,
      code: entry.code,
      area: entry.area ?? null,
      note: entry.note ?? null,
      view: entry.view ?? null,
      x: entry.x ?? null,
      y: entry.y ?? null,
      anchorPhotoId: entry.anchorPhotoId ?? null,
      clientMutationId: entry.clientMutationId ?? null,
    },
    select: {
      id: true,
      code: true,
      area: true,
      note: true,
      view: true,
      x: true,
      y: true,
      anchorPhotoId: true,
    },
  });
  await assertPhaseStillSignable(orgId, inspectionId, phase, tx);
  return { ok: true, damage };
}

/** Pickup sign-off payload. Signature keys are server-minted (audit #1). */
