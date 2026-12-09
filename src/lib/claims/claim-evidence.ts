import "server-only";
import type { ClaimDamageLink, Prisma } from "@prisma/client";
import { logAction } from "@/lib/audit";
import { lockInspectionOrder } from "@/lib/inspection-core";
import { isPhaseSigned, type InspectionPhase } from "@/lib/inspection-shared";
import { isOrgNamespacedKey } from "@/lib/storage";
import { CLAIM_EDITABLE_STATUSES } from "./claim-kinds";
import { bumpClaimVersion, lockClaimRow, type ClaimActor } from "./claim";
import { refuse, type ClaimResult } from "./claim-refusal";

/**
 * THE single writer for `ClaimDamageLink` (spec §4.4 rule 5, §5.3). Lock
 * order (§5.0): read the claim WITHOUT a lock only to learn which Order to
 * lock, take `lockInspectionOrder` FIRST, THEN `FOR UPDATE` the Claim row
 * and treat the locked re-read as authoritative. A writer that locked the
 * claim first and then asked for the Order would ABBA with a concurrent
 * void that holds the Order and then reads claims (C-57).
 *
 * Link-time rule (§5.3 step 5): a mark on an UNSIGNED phase is never
 * linkable, which is what keeps the two pre-sign delete paths (§0.3) from
 * ever meeting a linked row. The sign transaction deletes declared marks
 * and stamps `*SignedAt` in ONE transaction under the same Order lock this
 * writer holds, so the inspection read below sees either the pre-sign row
 * (refuse) or the post-sign row (link).
 *
 * C-30: `phase` and `damageCodeSnapshot` are copied HERE from the row just
 * read, never from the client body (claimLinkSchema carries ids only).
 */
type Tx = Prisma.TransactionClient;

interface LockedForEvidence {
  status: string;
  version: number;
  inspectionId: string;
  vehicleId: string | null;
}

/** Steps 1-2 of §5.3, shared by every evidence writer: unlocked read for the
 *  Order, Order lock, locked re-read, version + editable checks. */
async function lockClaimForEvidence(
  tx: Tx,
  orgId: string,
  claimId: string,
  expectedVersion: number
): Promise<ClaimResult<{ locked: LockedForEvidence }>> {
  const unlocked = await tx.claim.findFirst({
    where: { id: claimId, orgId },
    select: { inspectionId: true },
  });
  if (!unlocked) return refuse("not-found");
  if (!unlocked.inspectionId) return refuse("inspection-not-found", { reason: "claim-cites-no-inspection" }, 422);
  await lockInspectionOrder(orgId, unlocked.inspectionId, tx);
  const row = await lockClaimRow(tx, orgId, claimId);
  if (!row) return refuse("not-found");
  if (row.version !== expectedVersion) return refuse("stale-version", { currentVersion: row.version });
  if (!CLAIM_EDITABLE_STATUSES.has(row.status)) return refuse("not-editable", { status: row.status });
  const authoritative = await tx.claim.findFirst({
    where: { id: claimId, orgId },
    select: { inspectionId: true, vehicleId: true },
  });
  if (!authoritative?.inspectionId) return refuse("inspection-not-found", { reason: "claim-cites-no-inspection" }, 422);
  return {
    ok: true,
    locked: {
      status: row.status,
      version: row.version,
      inspectionId: authoritative.inspectionId,
      vehicleId: authoritative.vehicleId,
    },
  };
}

export type LinkDamagesResult = ClaimResult<{ links: ClaimDamageLink[]; version: number }>;

/** §5.3 */
export async function linkDamages(
  tx: Tx,
  orgId: string,
  claimId: string,
  expectedVersion: number,
  damageIds: readonly string[],
  actor: ClaimActor
): Promise<LinkDamagesResult> {
  const lock = await lockClaimForEvidence(tx, orgId, claimId, expectedVersion);
  if (!lock.ok) return lock;
  const { inspectionId, vehicleId } = lock.locked;

  const inspection = await tx.loadInspection.findFirst({
    where: { id: inspectionId, orgId },
    select: { status: true, pickupSignedAt: true, deliverySignedAt: true, vehicleId: true },
  });
  if (!inspection) return refuse("inspection-not-found", { inspectionId }, 422);

  // Every id must come back — a missing one is another org's (RLS hides it,
  // C-1) or another inspection's. Refuse and write NOTHING.
  const marks = await tx.inspectionDamage.findMany({
    where: { id: { in: [...damageIds] }, orgId, inspectionId },
    select: { id: true, phase: true, code: true },
  });
  const found = new Set(marks.map((m) => m.id));
  const missing = damageIds.filter((id) => !found.has(id));
  if (missing.length > 0) return refuse("damage-not-on-inspection", { missing });

  for (const mark of marks) {
    if (!isPhaseSigned(inspection, mark.phase as InspectionPhase)) {
      return refuse("phase-unsigned", { damageId: mark.id, phase: mark.phase });
    }
  }

  const existing = await tx.claimDamageLink.findMany({
    where: { orgId, claimId, damageId: { in: [...damageIds] } },
    select: { damageId: true },
  });
  if (existing.length > 0) {
    // Do not silently skip: the client's cache is stale (C-4).
    return refuse("already-linked", { damageIds: existing.map((l) => l.damageId) });
  }

  await tx.claimDamageLink.createMany({
    data: marks.map((mark) => ({
      orgId,
      claimId,
      damageId: mark.id,
      vehicleId,
      phase: mark.phase,
      damageCodeSnapshot: mark.code,
    })),
  });
  const links = await tx.claimDamageLink.findMany({
    where: { orgId, claimId, damageId: { in: marks.map((m) => m.id) } },
    orderBy: { createdAt: "asc" },
  });
  const version = await bumpClaimVersion(tx, orgId, claimId, expectedVersion);
  await logAction(
    actor.session,
    {
      action: "claim.evidence.link",
      entityType: "Claim",
      entityId: claimId,
      changes: { damageIds: marks.map((m) => m.id), phases: marks.map((m) => m.phase) },
      route: actor.route,
      ip: actor.ip,
      userAgent: actor.userAgent,
    },
    tx
  );
  return { ok: true, links, version };
}

/** §5.3 — hard delete of the link (a correction while editable, not history). */
export async function unlinkDamage(
  tx: Tx,
  orgId: string,
  claimId: string,
  expectedVersion: number,
  damageId: string,
  actor: ClaimActor
): Promise<ClaimResult<{
  version: number;
  removedRepairInvoiceFileKey: string | null;
}>> {
  const lock = await lockClaimForEvidence(tx, orgId, claimId, expectedVersion);
  if (!lock.ok) return lock;
  const link = await tx.claimDamageLink.findFirst({
    where: { orgId, claimId, damageId },
    select: { repairInvoiceFileKey: true },
  });
  if (!link) return refuse("link-not-found");
  const res = await tx.claimDamageLink.deleteMany({ where: { orgId, claimId, damageId } });
  if (res.count === 0) return refuse("link-not-found");
  const version = await bumpClaimVersion(tx, orgId, claimId, expectedVersion);
  await logAction(
    actor.session,
    {
      action: "claim.evidence.unlink",
      entityType: "Claim",
      entityId: claimId,
      changes: { damageId },
      route: actor.route,
      ip: actor.ip,
      userAgent: actor.userAgent,
    },
    tx
  );
  return {
    ok: true,
    version,
    removedRepairInvoiceFileKey: link.repairInvoiceFileKey,
  };
}

/** §5.3 — the upload route calls this AFTER putDocument minted `fileKey`
 *  under `claims/${orgId}`; the writer re-asserts the namespace (audit #1)
 *  and the route owns durable PUT/receipt/cleanup intent handling. */
export async function attachRepairInvoice(
  tx: Tx,
  orgId: string,
  claimId: string,
  expectedVersion: number,
  damageId: string,
  fileKey: string,
  actor: ClaimActor
): Promise<ClaimResult<{
  link: ClaimDamageLink;
  version: number;
  previousRepairInvoiceFileKey: string | null;
}>> {
  if (!isOrgNamespacedKey(fileKey, orgId, "claims")) {
    return refuse("link-not-found", { reason: "file-key-outside-org-namespace" });
  }
  const lock = await lockClaimForEvidence(tx, orgId, claimId, expectedVersion);
  if (!lock.ok) return lock;
  const previous = await tx.claimDamageLink.findFirst({
    where: { orgId, claimId, damageId },
    select: { repairInvoiceFileKey: true },
  });
  if (!previous) return refuse("link-not-found");
  const res = await tx.claimDamageLink.updateMany({
    where: { orgId, claimId, damageId },
    data: { repairInvoiceFileKey: fileKey },
  });
  if (res.count === 0) return refuse("link-not-found");
  const link = await tx.claimDamageLink.findFirst({ where: { orgId, claimId, damageId } });
  if (!link) return refuse("link-not-found");
  const version = await bumpClaimVersion(tx, orgId, claimId, expectedVersion);
  await logAction(
    actor.session,
    {
      action: "claim.evidence.invoice",
      entityType: "Claim",
      entityId: claimId,
      changes: { damageId },
      route: actor.route,
      ip: actor.ip,
      userAgent: actor.userAgent,
    },
    tx
  );
  return {
    ok: true,
    link,
    version,
    previousRepairInvoiceFileKey: previous.repairInvoiceFileKey,
  };
}

/** Estimate / vendor on one link — the same lock sequence. */
export async function updateLinkDetails(
  tx: Tx,
  orgId: string,
  claimId: string,
  expectedVersion: number,
  damageId: string,
  detail: { estimateCents?: number | null; repairVendor?: string | null },
  actor: ClaimActor
): Promise<ClaimResult<{ link: ClaimDamageLink; version: number }>> {
  if (
    detail.estimateCents !== null &&
    detail.estimateCents !== undefined &&
    (!Number.isInteger(detail.estimateCents) || detail.estimateCents < 0)
  ) {
    throw new Error(`estimateCents must be non-negative integer cents, got ${detail.estimateCents}`);
  }
  const lock = await lockClaimForEvidence(tx, orgId, claimId, expectedVersion);
  if (!lock.ok) return lock;
  const res = await tx.claimDamageLink.updateMany({ where: { orgId, claimId, damageId }, data: detail });
  if (res.count === 0) return refuse("link-not-found");
  const link = await tx.claimDamageLink.findFirst({ where: { orgId, claimId, damageId } });
  if (!link) return refuse("link-not-found");
  const version = await bumpClaimVersion(tx, orgId, claimId, expectedVersion);
  await logAction(
    actor.session,
    {
      action: "claim.evidence.detail",
      entityType: "Claim",
      entityId: claimId,
      changes: { damageId, ...detail },
      route: actor.route,
      ip: actor.ip,
      userAgent: actor.userAgent,
    },
    tx
  );
  return { ok: true, link, version };
}
