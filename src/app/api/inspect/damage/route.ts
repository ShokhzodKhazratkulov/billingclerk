/**
 * Public structured damage entries (eBOL v1, Phase 1b) — the capture page's
 * damage list (graphical diagram deferred; DATAPOINTS captured). No session:
 * the token is the credential, resolved FIRST; dead links answer a uniform
 * 404. Phase is stamped from the TOKEN, never the client — a Pickup link
 * records the driver's origin assessment, a Delivery link the consignee's
 * exception.
 *
 *   POST   {token, code, area?, note?} → add an entry (pre-sign only)
 *   DELETE ?token=&id=                 → remove an entry (pre-sign only)
 */
import { NextRequest, NextResponse } from "next/server";
import { withOrg } from "@/lib/with-org";
import { logAction } from "@/lib/audit";
import type { OrgSession } from "@/lib/require-auth";
import { captureError } from "@/lib/observe";
import { errorText, isFkViolation } from "@/lib/prisma-errors";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { parseOr400, inspectionDamageCreateSchema } from "@/lib/validation";
import {
  addInspectionDamage,
  isForeignKeyConflict,
  isPhaseSignedError,
  lockInspectionOrder,
  resolveInspectionToken,
} from "@/lib/inspection";
import { canSignPhase, INSPECTION_DAMAGE_CAP } from "@/lib/inspection-shared";
import { damageDeleteOutcome } from "@/lib/inspection-condition-reconcile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body: unknown = await request.json().catch(() => null);
    const token = (body as { token?: unknown } | null)?.token;
    const resolved = await resolveInspectionToken(typeof token === "string" ? token : null);
    if (resolved.state !== "ok") {
      return NextResponse.json({ error: "Invalid or expired link" }, { status: 404 });
    }
    const rl = await checkRateLimit("inspect", resolved.tokenId);
    if (!rl.ok) return rateLimitedResponse(rl);

    const parsed = parseOr400(inspectionDamageCreateSchema, body);
    if (parsed instanceof NextResponse) return parsed;

    // Cap + pre-sign guard + post-insert re-read all live in addInspectionDamage
    // (mirror of the photo path) — a concurrent sign throws PhaseSignedError and
    // rolls the tx back (F9).
    const result = await withOrg(resolved.orgId, (tx) =>
      addInspectionDamage(
        resolved.orgId,
        resolved.inspectionId,
        resolved.phase,
        {
          code: parsed.code,
          area: parsed.area ?? null,
          note: parsed.note ?? null,
          view: parsed.view ?? null,
          x: parsed.x ?? null,
          y: parsed.y ?? null,
          anchorPhotoId: parsed.anchorPhotoId ?? null,
          clientMutationId: parsed.clientMutationId ?? null,
        },
        tx
      )
    );
    if (!result.ok) {
      if (result.reason === "idempotency_collision") {
        return NextResponse.json(
          { error: "This client mutation ID was already used for another damage record." },
          { status: 409 }
        );
      }
      return result.reason === "cap"
        ? NextResponse.json(
            { error: `Damage entry limit reached (${INSPECTION_DAMAGE_CAP} per phase).` },
            { status: 409 }
          )
        : NextResponse.json({ error: "This phase has already been signed." }, { status: 409 });
    }
    return NextResponse.json({
      damage: result.damage,
      ...(result.replayed ? { replayed: true } : {}),
    });
  } catch (error) {
    // A concurrent sign rolled the insert back (F9) — 409, not 500.
    if (isPhaseSignedError(error)) {
      return NextResponse.json({ error: "This phase has already been signed." }, { status: 409 });
    }
    captureError(error, { scope: "api.inspect.damage.POST" });
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const params = new URL(request.url).searchParams;
    const resolved = await resolveInspectionToken(params.get("token"));
    if (resolved.state !== "ok") {
      return NextResponse.json({ error: "Invalid or expired link" }, { status: 404 });
    }
    const rl = await checkRateLimit("inspect", resolved.tokenId);
    if (!rl.ok) return rateLimitedResponse(rl);
    const id = params.get("id");
    if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });

    const outcome = await withOrg(resolved.orgId, async (tx) => {
      // The same row lock the sign transition takes, BEFORE the guard read.
      // Removing the last mark changes the answer to "does this phase have
      // condition marks", and `signPickup`/`signDelivery` write the clean claim
      // conditioned on that answer in a separate statement from the count that
      // produced it. Under READ COMMITTED a delete committing in between makes
      // the row say "marks exist, therefore no clean claim" about a phase that
      // now has none — the mirror of the insert race, and it costs the driver
      // an attestation they made rather than fabricating one.
      await lockInspectionOrder(resolved.orgId, resolved.inspectionId, tx);
      const row = await tx.loadInspection.findFirst({
        where: { id: resolved.inspectionId, orgId: resolved.orgId },
        select: { status: true },
      });
      // EXISTENCE IS PROBED BEFORE THE SEAL IS CONSULTED (F6). The four-case
      // ordering is `damageDeleteOutcome`'s, in inspection-condition-reconcile.ts,
      // where a test can enumerate it — this route has none, and the ordering is
      // the entire claim. Safe under concurrency because the order lock above is
      // held for the whole transaction, so no sign or insert can land between
      // this probe and the delete beneath it.
      const existing = await tx.inspectionDamage.findFirst({
        where: {
          id,
          orgId: resolved.orgId,
          inspectionId: resolved.inspectionId,
          phase: resolved.phase,
        },
        select: { id: true },
      });
      const outcome = damageDeleteOutcome({
        exists: existing !== null,
        sealed: !row || !canSignPhase(row.status, resolved.phase),
      });
      if (outcome !== "delete") return outcome;
      // Unlink this mark's close-ups FIRST. The FK is ON DELETE NO ACTION on
      // purpose (SET NULL would null orgId too and raise a not-null violation),
      // so a bare delete of a mark that has a close-up would 500. Unlinking
      // rather than deleting also keeps the photo: the driver did take it, and
      // captured evidence is never destroyed as a side effect of reclassifying
      // the mark it was attached to.
      await tx.inspectionPhoto.updateMany({
        where: {
          orgId: resolved.orgId,
          inspectionId: resolved.inspectionId,
          phase: resolved.phase,
          damageId: id,
        },
        data: { damageId: null },
      });
      // Scoped to the token's inspection AND phase (mirror of the photo route).
      const res = await tx.inspectionDamage.deleteMany({
        where: { id, orgId: resolved.orgId, inspectionId: resolved.inspectionId, phase: resolved.phase },
      });
      if (res.count === 0) return "missing" as const;
      // Removal is a routine driver action now that condition marks are
      // captured in the camera, so it has to leave a trace. Same synthetic
      // token actor the sign route uses for this session-less surface.
      const actor: OrgSession = {
        userId: `token:${resolved.inspectionId}`,
        email: "",
        orgId: resolved.orgId,
        role: "driver",
      };
      await logAction(
        actor,
        {
          action: "loadInspection.damage.delete",
          // Keyed to the INSPECTION, not the deleted row: the activity feed
          // turns entityType+entityId into a link, and a link to a damage id
          // resolves to nothing. The removed mark's id travels in changes,
          // where it is evidence rather than a broken href.
          entityType: "LoadInspection",
          entityId: resolved.inspectionId,
          changes: { damageId: id, phase: resolved.phase },
          route: "DELETE /api/inspect/damage",
        },
        tx
      );
      return "ok" as const;
    });
    if (outcome === "signed") {
      return NextResponse.json({ error: "This phase has already been signed." }, { status: 409 });
    }
    if (outcome === "missing") {
      // `code` is the machine-readable half: a native client retrying a delete
      // whose ACK was lost has to tell "the row is already gone" (its intent is
      // satisfied) from "this link is dead" (refresh the token and try again).
      // Both are 404s and only this field separates them. Since the sign
      // transaction reconciles declared removals (F6), this is also the answer
      // that retires a delete the SIGNATURE already carried out — the reason
      // the existence probe above runs ahead of the signed guard.
      return NextResponse.json(
        { error: "Damage entry not found", code: "damage_not_found" },
        { status: 404 }
      );
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    // A close-up photo attached to this mark BETWEEN the unlink and the delete
    // fires the end-of-statement FK check. The transaction rolls back whole, so
    // this is a retryable conflict rather than a server fault.
    // SAF-4a (spec §0.3(iv), C-28): a mark a filed claim cites is held by
    // ClaimDamageLink_orgId_damageId_fkey (RESTRICT). Normal flow never gets
    // here (a linked mark is on a SIGNED phase, refused above as "signed"),
    // so this is the raw backstop — and it must not masquerade as the
    // retryable close-up race below, which the native client would retry.
    // Classified through isFkViolation (shape-robust; its message-text branch
    // also recognises PostgreSQL 18's SQLSTATE 23001 restrict_violation, which
    // production raises for a RESTRICT refusal), not the narrower
    // isForeignKeyConflict below.
    if (isFkViolation(error) && /ClaimDamageLink/.test(errorText(error))) {
      return NextResponse.json(
        { error: "This condition mark is cited by a filed claim and cannot be removed.", code: "damage_cited_by_claim" },
        { status: 409 }
      );
    }
    if (isForeignKeyConflict(error)) {
      // `code` is not decoration. The native client classifies every unhandled
      // 4xx as `blocked`, which is terminal for the life of the install, so a
      // 409 that only SAYS "try again" would strand the delete permanently and
      // leave the removed mark on the signed document. The client allowlists
      // this code as retryable.
      return NextResponse.json(
        {
          error: "This condition mark was linked while it was being removed. Try again.",
          code: "link_race",
        },
        { status: 409 }
      );
    }
    captureError(error, { scope: "api.inspect.damage.DELETE" });
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}
