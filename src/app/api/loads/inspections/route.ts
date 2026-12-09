/**
 * Load inspections (eBOL v1, Phase 1b) — org-side management of the ONE active
 * BOL per load and its tokenized public capture links.
 *
 *   POST   {loadId, phase}                → mint/rotate a capture link (the only
 *                                           response that ever carries a token URL)
 *   GET    ?loadId=                       → the load's active inspection + per-phase
 *                                           photo/damage counts + link liveness
 *   PATCH  {id, action:"void", voidReason} → void (terminal) + revoke all live links
 *   DELETE ?id=&phase=                    → revoke the phase's live links
 *
 * LoadInspection/Photo/Damage/Load/AuditLog are RLS-governed (P3): every tenant
 * read/write runs inside one withOrg(org.orgId) tx and the audit row shares that
 * tx. InspectionToken is RLS-EXEMPT (resolved by token pre-org on the public
 * surface — see the model comment), so its queries carry the app-layer orgId
 * filter as the only (and sufficient) scope.
 *
 * Token VALUES never appear in GET responses — only the minting POST returns the
 * URL (invitations precedent: the link is exposed once, to the authorized minter).
 */
import { NextRequest, NextResponse } from "next/server";
import type { LoadInspection } from "@prisma/client";
import { clientIp } from "@/lib/client-ip";
import prisma from "@/lib/db";
import { requireOrgSession } from "@/lib/require-auth";
import { requireRole } from "@/lib/require-role";
import { parseOr400, inspectionLinkCreateSchema, inspectionVoidSchema } from "@/lib/validation";
import { captureError } from "@/lib/observe";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { isUniqueViolation } from "@/lib/prisma-errors";
import {
  getOrCreateActiveInspection,
  rotateInspectionToken,
  VehicleSelectionRequiredError,
  voidInspection,
} from "@/lib/inspection";
import { INSPECTION_PHASES, type InspectionPhase } from "@/lib/inspection-shared";
import { lockInspectionOrder } from "@/lib/inspection-core";
import { countLiveClaimsCitingInspection } from "@/lib/claims/claim-evidence-guard";
import { directInspectionExecutionScope } from "@/lib/inspection-execution-scope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** App base URL for capture links (invitations-route precedent: QBO already
 *  uses APP_URL; fall back to the auth URL, then the prod alias). */
function appUrl(): string {
  return (process.env.APP_URL || process.env.BETTER_AUTH_URL || "https://haulspan.app").replace(/\/$/, "");
}

/** The lean org-side inspection payload: status + sign timestamps only. No
 *  signature/storage keys (audit #1) and no token values ever leave here. */
function leanInspection(row: LoadInspection) {
  return {
    id: row.id,
    loadId: row.loadId,
    vehicleId: row.vehicleId,
    status: row.status,
    pickupSignedAt: row.pickupSignedAt,
    deliverySignedAt: row.deliverySignedAt,
    voidedAt: row.voidedAt,
    voidReason: row.voidReason,
    createdAt: row.createdAt,
  };
}

/** POST {loadId, phase} — create-or-get the load's active inspection, rotate
 *  the phase's capture token, return the public URL. Accountants may mint too
 *  (they chase BOLs for billing); readonly may not.
 *
 *  S5 NOTE: web-link minting retained for API compatibility only — the org UI
 *  no longer calls this (it uses POST /api/loads/inspections/send, which DMs
 *  the driver via the TMA instead of handing a URL to the dispatcher). Nothing
 *  here is deleted or repurposed; a caller that still wants a raw mint/rotate
 *  URL (e.g. a future non-Telegram driver flow) can keep using this. */
export async function POST(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher", "accountant"]);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(inspectionLinkCreateSchema, await request.json());
    if (parsed instanceof NextResponse) return parsed;

    // The whole withOrg operation, so a lost create race (getOrCreateActive-
    // Inspection's unique violation, now propagated not swallowed — see its
    // note) can be retried on a FRESH tx, where the winner's row is found (F8).
    const runMint = () =>
      withOrg(org.orgId, async (tx) => {
        // Verify the load is in THIS org first — a cross-org loadId is a clean
        // 404, not an FK error or a cross-tenant inspection (RLS is the backstop).
        const load = await tx.load.findFirst({
          where: { id: parsed.loadId, orgId: org.orgId },
          select: { id: true, driverId: true },
        });
        if (!load) return null;
        // A BOL is a legal doc that must name the driver (census requirement) —
        // block minting a capture link for a driverless load, server-enforced
        // (C-2), so the printed doc never renders Driver "—".
        if (!load.driverId) return "no_driver" as const;
        const inspection = await getOrCreateActiveInspection(org.orgId, parsed.loadId, tx, parsed.vehicleId);
        if (!inspection.vehicleId) {
          throw new VehicleSelectionRequiredError();
        }
        const token = await rotateInspectionToken(
          org.orgId,
          inspection.id,
          parsed.phase,
          directInspectionExecutionScope({
            driverId: load.driverId,
            loadId: parsed.loadId,
            vehicleId: inspection.vehicleId,
          }),
          tx
        );
        await logAction(
          org,
          {
            action: "loadInspection.link",
            entityType: "LoadInspection",
            entityId: inspection.id,
            changes: { loadId: parsed.loadId, phase: parsed.phase },
            route: "POST /api/loads/inspections",
            ip: clientIp(request),
            userAgent: request.headers.get("user-agent") ?? undefined,
          },
          tx
        );
        return { inspection, token };
      });

    let result: Awaited<ReturnType<typeof runMint>>;
    try {
      result = await runMint();
    } catch (error) {
      // Lost the active-inspection create race — retry ONCE against a fresh tx,
      // which now reads the winner's row instead of trying to create.
      if (!isUniqueViolation(error)) throw error;
      result = await runMint();
    }

    if (result === null) {
      return NextResponse.json({ error: "Load not found" }, { status: 404 });
    }
    if (result === "no_driver") {
      return NextResponse.json(
        { error: "Assign a driver to this load before creating an inspection link" },
        { status: 409 }
      );
    }
    return NextResponse.json({
      inspection: leanInspection(result.inspection),
      // The one place a capture URL is ever returned (to the authorized minter).
      url: `${appUrl()}/inspect/${result.token.token}`,
    });
  } catch (error) {
    if (error instanceof VehicleSelectionRequiredError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (isUniqueViolation(error)) {
      // A unique violation survived the single retry (extremely unlikely) — a
      // concurrent mint; the client just retries.
      return NextResponse.json(
        { error: "An inspection is already being created for this load. Try again." },
        { status: 409 }
      );
    }
    captureError(error, { scope: "api.loads.inspections.POST", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to create inspection link" }, { status: 500 });
  }
}

/** GET ?loadId= — the load's ACTIVE (non-voided) inspection with per-phase
 *  photo/damage counts and whether a live capture link exists per phase.
 *  {inspection: null} when the load has none. Any org member may read. */
export async function GET(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  try {
    const searchParams = new URL(request.url).searchParams;
    const loadId = searchParams.get("loadId");
    const vehicleId = searchParams.get("vehicleId");
    if (!loadId) return NextResponse.json({ error: "loadId required" }, { status: 400 });

    const scoped = await withOrg(org.orgId, async (tx) => {
      const row = await tx.loadInspection.findFirst({
        // prisma-not-ok: status is NOT NULL (default "Draft") — no NULL rows to drop.
        where: { orgId: org.orgId, loadId, vehicleId: vehicleId || null, status: { not: "Voided" } },
      });
      if (!row) return null;
      const pickupPhotos = await tx.inspectionPhoto.count({
        where: { orgId: org.orgId, inspectionId: row.id, phase: "Pickup" },
      });
      const deliveryPhotos = await tx.inspectionPhoto.count({
        where: { orgId: org.orgId, inspectionId: row.id, phase: "Delivery" },
      });
      const pickupDamages = await tx.inspectionDamage.count({
        where: { orgId: org.orgId, inspectionId: row.id, phase: "Pickup" },
      });
      const deliveryDamages = await tx.inspectionDamage.count({
        where: { orgId: org.orgId, inspectionId: row.id, phase: "Delivery" },
      });
      return {
        row,
        photoCounts: { Pickup: pickupPhotos, Delivery: deliveryPhotos },
        damageCounts: { Pickup: pickupDamages, Delivery: deliveryDamages },
      };
    });
    if (!scoped) return NextResponse.json({ inspection: null });

    // Link liveness per phase. InspectionToken is RLS-EXEMPT → bare prisma read;
    // the app-layer orgId+inspectionId filter is the scope. phase names only —
    // NEVER token values (only the minting POST returns a URL).
    const liveTokens = await prisma.inspectionToken.findMany({
      where: {
        orgId: org.orgId,
        inspectionId: scoped.row.id,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: { phase: true },
    });
    const livePhases = new Set(liveTokens.map((t) => t.phase));

    return NextResponse.json({
      inspection: {
        ...leanInspection(scoped.row),
        photoCounts: scoped.photoCounts,
        damageCounts: scoped.damageCounts,
        activeTokens: {
          Pickup: livePhases.has("Pickup"),
          Delivery: livePhases.has("Delivery"),
        },
      },
    });
  } catch (error) {
    captureError(error, { scope: "api.loads.inspections.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to fetch inspection" }, { status: 500 });
  }
}

/** PATCH {id, action:"void", voidReason} — void the inspection (terminal;
 *  status-guarded single-use updateMany) AND revoke every live capture link.
 *  Admin/dispatcher only — a void erases capture progress from the doc flow. */
export async function PATCH(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;
  try {
    const body: unknown = await request.json();
    // action discriminator kept outside the zod schema so future PATCH actions
    // extend here without loosening inspectionVoidSchema.
    if ((body as { action?: unknown } | null)?.action !== "void") {
      return NextResponse.json({ error: 'Unsupported action — expected "void"' }, { status: 400 });
    }
    const parsed = parseOr400(inspectionVoidSchema, body);
    if (parsed instanceof NextResponse) return parsed;

    const outcome = await withOrg(org.orgId, async (tx) => {
      // SAF-4a (spec §5.6, §12.2): a LIVE claim citing this inspection makes
      // it evidence — refuse before voiding. The guard read runs AFTER the
      // same Order lock voidInspection takes first thing (so a claim being
      // filed concurrently serializes here); voidInspection re-takes it
      // idempotently within the transaction.
      await lockInspectionOrder(org.orgId, parsed.id, tx);
      if ((await countLiveClaimsCitingInspection(tx, org.orgId, parsed.id)) > 0) return "cited" as const;
      const res = await voidInspection(org.orgId, parsed.id, parsed.voidReason, tx);
      if (!res.ok) {
        // count-0 collapses "not found / not yours" and "already Voided" —
        // discriminate for a truthful status code (404 vs 409).
        const exists = await tx.loadInspection.findFirst({
          where: { id: parsed.id, orgId: org.orgId },
          select: { id: true },
        });
        return exists ? ("conflict" as const) : ("not_found" as const);
      }
      // Voiding kills the links. resolveInspectionToken already treats a Voided
      // target as invalid — this hard-revoke is belt-and-braces AND keeps GET's
      // activeTokens honest for any later inspection on the same load.
      await tx.inspectionToken.updateMany({
        where: { orgId: org.orgId, inspectionId: parsed.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await logAction(
        org,
        {
          action: "loadInspection.void",
          entityType: "LoadInspection",
          entityId: parsed.id,
          changes: { voidReason: parsed.voidReason },
          route: "PATCH /api/loads/inspections",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return "ok" as const;
    });

    if (outcome === "not_found") {
      return NextResponse.json({ error: "Inspection not found" }, { status: 404 });
    }
    if (outcome === "conflict") {
      return NextResponse.json({ error: "This inspection is already voided." }, { status: 409 });
    }
    if (outcome === "cited") {
      return NextResponse.json(
        { error: "inspection_cited_by_claim", message: "A claim cites this inspection as evidence. Void the claim first." },
        { status: 409 }
      );
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    captureError(error, { scope: "api.loads.inspections.PATCH", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to void inspection" }, { status: 500 });
  }
}

/** DELETE ?id=&phase= — revoke the phase's live capture links (the inspection
 *  itself is untouched; a new link can be minted any time). */
export async function DELETE(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher", "accountant"]);
  if (org instanceof NextResponse) return org;
  try {
    const params = new URL(request.url).searchParams;
    const id = params.get("id");
    if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
    const phaseRaw = params.get("phase");
    const phase: InspectionPhase | undefined = INSPECTION_PHASES.find((p) => p === phaseRaw);
    if (!phase) {
      return NextResponse.json({ error: "phase must be Pickup or Delivery" }, { status: 400 });
    }

    const revoked = await withOrg(org.orgId, async (tx) => {
      // Verify the inspection is in THIS org FIRST (the token table is exempt,
      // so this org-scoped read is what stops a cross-tenant revoke probe).
      const inspection = await tx.loadInspection.findFirst({
        where: { id, orgId: org.orgId },
        select: { id: true },
      });
      if (!inspection) return null;
      const res = await tx.inspectionToken.updateMany({
        where: { orgId: org.orgId, inspectionId: id, phase, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await logAction(
        org,
        {
          action: "loadInspection.revokeToken",
          entityType: "LoadInspection",
          entityId: id,
          changes: { phase, revoked: res.count },
          route: "DELETE /api/loads/inspections",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return res.count;
    });

    if (revoked === null) {
      return NextResponse.json({ error: "Inspection not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, revoked });
  } catch (error) {
    captureError(error, { scope: "api.loads.inspections.DELETE", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to revoke link" }, { status: 500 });
  }
}
