/**
 * POST /api/inspect/sign — the public sign-off, the ONE transition on this
 * surface (eBOL v1, Phase 1b). Multipart because signatures are canvas PNGs:
 *
 *   Pickup link:   token, consignorName (1-120), consignorSignature (PNG ≤2MB),
 *                  driverSignature (PNG ≤2MB), lat?, lng?
 *                  [pickupDriverName is ACCEPTED but not stored — the driver of
 *                   record comes from the Load's driver relation]
 *   Delivery link: token, consigneeName (1-120), consigneeSignature (PNG ≤2MB),
 *                  lat?, lng?
 *
 * Server rules (C-2 — never display-only):
 *   - Every required photo angle must exist for the phase (422).
 *   - The transition itself is signPickup/signDelivery's SINGLE-USE updateMany
 *     (C-7): Draft→PickupSigned / PickupSigned→Completed; count 0 → 409
 *     "Already signed" (race or replay, same answer).
 *
 * Signature keys are server-minted into documents/inspections/<orgId>/… before
 * the tx (driver-docs order; orphan-on-guard-failure accepted). The audit row
 * uses a SYNTHETIC actor — no session exists here; OrgSession is structural, so
 * {userId:"token:<inspectionId>", role:"driver"} needs no audit.ts change.
 */
import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { logAction } from "@/lib/audit";
import type { OrgSession } from "@/lib/require-auth";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { isStorageConfigured, putDocument } from "@/lib/storage";
import {
  attestationAuditFragment,
  attestationIsDeclared,
  resolveInspectionToken,
  signDelivery,
  signPickup,
} from "@/lib/inspection";
import { missingRequiredPhotoAngles } from "@/lib/inspection-shared";
import {
  parseDeclaredRemovedMarks,
  reconciliationAuditFragment,
} from "@/lib/inspection-condition-reconcile";
import { notifyOperatorDriverEvent } from "@/lib/telegram/operator-driver-event";
import { clientMutationIdSchema } from "@/lib/validation";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { authorizeInspectionExecutionScope } from "@/lib/inspection-execution-authority";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SIGNATURE_MAX_BYTES = 2 * 1024 * 1024; // 2MB — a signature-pad PNG is tiny
const NAME_MAX = 120;

/** Typed signer name: trimmed, 1..120 chars, or null when absent/invalid. */
function readName(v: FormDataEntryValue | null): string | null {
  if (typeof v !== "string") return null;
  const trimmed = v.trim();
  return trimmed.length >= 1 && trimmed.length <= NAME_MAX ? trimmed : null;
}

/** A drawn-signature part: PNG from the pad's canvas.toBlob, ≤2MB, non-empty.
 *  Returns the File, or the problem as a string (route → 400). */
function readSignatureFile(v: FormDataEntryValue | null): File | string {
  if (!(v instanceof File) || v.size === 0) return "signature file is required";
  if (v.type !== "image/png") return "signature must be a PNG";
  if (v.size > SIGNATURE_MAX_BYTES) return "signature too large (max 2MB)";
  return v;
}

/** Optional GPS coordinate: absent/empty → null; a present value must be a
 *  finite float within ±bound or the whole request is a 400 ("bad"). */
function readCoordinate(v: FormDataEntryValue | null, bound: number): number | null | "bad" {
  if (v === null || v === "") return null;
  if (typeof v !== "string") return "bad";
  const n = Number.parseFloat(v);
  if (!Number.isFinite(n) || Math.abs(n) > bound) return "bad";
  return n;
}

/** When the GPS fix was taken. Rejects garbage rather than storing an epoch. */
function readTimestamp(v: FormDataEntryValue | null): Date | null | "bad" {
  if (v === null || v === "") return null;
  if (typeof v !== "string") return "bad";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "bad" : d;
}

/**
 * An ISO instant claimed by the client, as a raw string.
 *
 * Kept as a STRING rather than parsed here: `clampAttestation` needs the
 * unparseable case to survive to the point where it can be replaced by the
 * server instant, and the audit row records the claim verbatim so a clamped
 * value stays recoverable. An empty/absent field is null — never invented.
 */
function readIsoInstant(v: FormDataEntryValue | null): string | null {
  if (typeof v !== "string") return null;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Reported horizontal accuracy in metres. Negative is meaningless. */
function readAccuracy(v: FormDataEntryValue | null): number | null | "bad" {
  if (v === null || v === "") return null;
  if (typeof v !== "string") return "bad";
  const n = Number.parseFloat(v);
  if (!Number.isFinite(n) || n < 0) return "bad";
  return n;
}

/**
 * The audit fragment for a condition attestation, or nothing.
 *
 * Emitted only when the client CLAIMED an instant, so an ordinary signature's
 * audit row is byte-identical to what it was before this build. The pair is the
 * point: `recorded` is read back inside the SAME transaction that wrote it, so
 * a clamped value and the raw claim that produced it are both recoverable —
 * the clamp is the one place this row does not simply believe the device.
 *
 * The phase's stored CONDITIONS ride the same read, so a claim the visibility
 * rule refused (`claimed` set, `recorded` null) carries the reason it was
 * refused instead of being indistinguishable from the marks rule. The shape
 * decision is `attestationAuditFragment`'s, in `inspection.ts`, where a test
 * can reach it — this route has none.
 */
async function attestationAudit(
  orgId: string,
  inspectionId: string,
  phase: "Pickup" | "Delivery",
  claimed: string | null,
  declared: boolean,
  tx: Parameters<Parameters<typeof withOrg>[1]>[0]
): Promise<{
  conditionNoDamage?: { claimed: string; recorded: string | null; conditions?: string };
}> {
  // Skipped for an undeclared client, because nothing was recorded for it: the
  // pair exists to make a CLAMPED value recoverable, and a fragment reading
  // `{claimed: "…", recorded: null}` on every stray request would read as a
  // clamp that fired rather than a claim that was never believed.
  if (!claimed || !declared) return {};
  const row = await tx.loadInspection.findFirst({
    where: { id: inspectionId, orgId },
    select:
      phase === "Pickup"
        ? { pickupConditionNoDamageAt: true, pickupConditions: true }
        : { deliveryConditionNoDamageAt: true, deliveryConditions: true },
  });
  const typed = row as {
    pickupConditionNoDamageAt?: Date | null;
    deliveryConditionNoDamageAt?: Date | null;
    pickupConditions?: string | null;
    deliveryConditions?: string | null;
  } | null;
  return {
    conditionNoDamage: attestationAuditFragment({
      claimed,
      recorded:
        phase === "Pickup"
          ? typed?.pickupConditionNoDamageAt
          : typed?.deliveryConditionNoDamageAt,
      conditions:
        phase === "Pickup" ? typed?.pickupConditions : typed?.deliveryConditions,
    }),
  };
}

export async function POST(request: NextRequest) {
  try {
    const formData = await request.formData();
    const tokenRaw = formData.get("token");
    const resolved = await resolveInspectionToken(typeof tokenRaw === "string" ? tokenRaw : null);
    if (resolved.state !== "ok") {
      return NextResponse.json({ error: "Invalid or expired link" }, { status: 404 });
    }
    const rl = await checkRateLimit("inspect", resolved.tokenId);
    if (!rl.ok) return rateLimitedResponse(rl);

    const clientMutationIdRaw = formData.get("clientMutationId");
    const parsedClientMutationId =
      typeof clientMutationIdRaw === "string"
        ? clientMutationIdSchema.safeParse(clientMutationIdRaw)
        : null;
    if (parsedClientMutationId && !parsedClientMutationId.success) {
      return NextResponse.json(
        { error: parsedClientMutationId.error.issues[0]?.message ?? "Invalid clientMutationId" },
        { status: 400 }
      );
    }
    const clientMutationId = parsedClientMutationId?.success
      ? parsedClientMutationId.data
      : null;
    if (!isStorageConfigured()) {
      return NextResponse.json(
        { error: "File storage isn't configured. Contact your dispatcher." },
        { status: 503 }
      );
    }

    const lat = readCoordinate(formData.get("lat"), 90);
    const lng = readCoordinate(formData.get("lng"), 180);
    if (lat === "bad" || lng === "bad") {
      return NextResponse.json({ error: "Invalid coordinates" }, { status: 400 });
    }
    // Provenance for that coordinate: when the FIX was taken and how accurate
    // the device claimed it was. Both optional — a client older than this build
    // sends neither, and null is the honest record of "we do not know".
    const locationAt = readTimestamp(formData.get("locationAt"));
    const locationAccuracyM = readAccuracy(formData.get("locationAccuracyM"));
    if (locationAt === "bad" || locationAccuracyM === "bad") {
      return NextResponse.json(
        { error: "Invalid location provenance" },
        { status: 400 }
      );
    }

    // The condition attestation, recorded with the signature. `conditionCapture`
    // is a CLIENT CAPABILITY declaration, not a permission: a client that sends
    // it speaks the condition contract, and one that does not behaves exactly as
    // it does today. The server records and prints; it does not refuse.
    //
    // The declaration is load-bearing, not decorative. This surface is
    // token-authenticated and session-less, so without it anyone holding an
    // inspection link could add one multipart field and write an affirmative
    // no-damage claim onto a signed legal document. `signPickup`/`signDelivery`
    // discard the instant unless the capability is declared.
    const conditionCapture = readName(formData.get("conditionCapture"));
    const conditionNoDamageAt = readIsoInstant(formData.get("conditionNoDamageAt"));

    // The marks the device retired before this signature (F6), applied inside
    // the transition transaction so a queued delete can no longer lose its race
    // with the seal. NOT validated into a 400: any refusal on this path is
    // terminal for the driver's signature (`classifySyncFailure` blocks a 4xx
    // for the life of the install), so an unreadable declaration degrades to
    // the legacy path and is recorded in the audit row instead.
    const declaredRemovedMarks = parseDeclaredRemovedMarks(
      formData.get("conditionMarksRemoved")
    );

    const { orgId, inspectionId, phase } = resolved;

    // Every required angle for THIS phase, checked before paying for signature
    // uploads. signPickup/signDelivery repeat the gate inside the transition tx.
    const photoAngles = await withOrg(orgId, (tx) =>
      tx.inspectionPhoto.findMany({
        where: { orgId, inspectionId, phase },
        select: { angle: true },
      })
    );
    const missingAngles = missingRequiredPhotoAngles(
      photoAngles.map((photo) => photo.angle)
    );
    if (missingAngles.length > 0) {
      return NextResponse.json(
        {
          error: "Capture every required photo angle before signing.",
          missingAngles,
        },
        { status: 422 }
      );
    }

    const ip = clientIp(request) ?? null;
    const userAgent = request.headers.get("user-agent") ?? null;
    const now = new Date();
    // Same namespace as the photos: documents/inspections/<orgId>/YYYY/MM/… so
    // isOrgNamespacedKey(key, orgId, "inspections") holds at the serve routes.
    const datePrefix = `inspections/${orgId}/${now.getUTCFullYear()}/${String(
      now.getUTCMonth() + 1
    ).padStart(2, "0")}`;

    // Synthetic audit actor for this session-less surface (see header comment).
    const actor: OrgSession = { userId: `token:${inspectionId}`, email: "", orgId, role: "driver" };

    if (phase === "Pickup") {
      const consignorName = readName(formData.get("consignorName"));
      if (!consignorName) {
        return NextResponse.json(
          { error: "consignorName is required (1-120 characters)" },
          { status: 400 }
        );
      }
      const consignorSig = readSignatureFile(formData.get("consignorSignature"));
      if (typeof consignorSig === "string") {
        return NextResponse.json({ error: `consignorSignature: ${consignorSig}` }, { status: 400 });
      }
      const driverSig = readSignatureFile(formData.get("driverSignature"));
      if (typeof driverSig === "string") {
        return NextResponse.json({ error: `driverSignature: ${driverSig}` }, { status: 400 });
      }

      const consignorSignatureKey = await putDocument(
        Buffer.from(await consignorSig.arrayBuffer()),
        { filename: "consignor-signature.png", contentType: "image/png", datePrefix }
      );
      const pickupDriverSignatureKey = await putDocument(
        Buffer.from(await driverSig.arrayBuffer()),
        { filename: "driver-signature.png", contentType: "image/png", datePrefix }
      );

      const result = await withOrg(orgId, async (tx) => {
        const authority = await authorizeInspectionExecutionScope(
          tx,
          orgId,
          resolved.inspection,
          "Pickup",
          resolved.executionScope,
          clientMutationId
        );
        if (!authority.ok) {
          return {
            ok: false as const,
            reason: "execution_scope_conflict" as const,
            authorityReason: authority.reason,
          };
        }
        if (authority.replayed) {
          return { ok: true as const, replayed: true as const };
        }
        const res = await signPickup(
          orgId,
          inspectionId,
          {
            consignorName,
            consignorSignatureKey,
            pickupDriverSignatureKey,
            lat,
            lng,
            locationAt,
            locationAccuracyM,
            ip,
            userAgent,
            clientMutationId,
            conditionCapture,
            conditionNoDamageAt,
            declaredRemovedMarks,
            executionScope: resolved.executionScope,
          },
          tx
        );
        if (res.ok && !res.replayed) {
          await logAction(
            actor,
            {
              action: "loadInspection.sign",
              entityType: "LoadInspection",
              entityId: inspectionId,
              changes: {
                phase,
                consignorName,
                ...reconciliationAuditFragment(
                  declaredRemovedMarks,
                  res.removedMarkIds ?? []
                ),
                ...(await attestationAudit(
                  orgId,
                  inspectionId,
                  "Pickup",
                  conditionNoDamageAt,
                  attestationIsDeclared(conditionCapture),
                  tx
                )),
              },
              route: "POST /api/inspect/sign",
              ip: ip ?? undefined,
              userAgent: userAgent ?? undefined,
            },
            tx
          );
        }
        return res;
      });
      if (!result.ok) {
        if (result.reason === "execution_scope_conflict") {
          const collision = result.authorityReason === "idempotency_collision";
          return NextResponse.json(
            {
              error: collision
                ? "This request ID was already used for different inspection authority."
                : "This inspection is no longer authorized by the current dispatch plan.",
              reason: collision ? "idempotency_collision" : result.reason,
              authorityReason: result.authorityReason,
            },
            { status: 409 }
          );
        }
        if (result.reason === "insufficient_evidence") {
          return NextResponse.json(
            {
              error: "Capture every required photo angle before signing.",
              missingAngles: result.missingAngles,
            },
            { status: 422 }
          );
        }
        return NextResponse.json({ error: "Already signed" }, { status: 409 });
      }
      if (!result.replayed) {
        await notifyOperatorDriverEvent(
          orgId,
          resolved.inspection.loadId,
          "Pickup inspection signed"
        );
      }
      return NextResponse.json({
        ok: true,
        status: "PickupSigned",
        ...(result.replayed ? { replayed: true } : {}),
        // What the signature actually removed. The native client does not read
        // it — its stranded delete settles when the route answers
        // `damage_not_found` — but a declaration that silently applied nothing
        // would be invisible to anyone smoking this surface by hand.
        ...(result.removedMarkIds?.length
          ? { conditionMarksRemoved: result.removedMarkIds }
          : {}),
      });
    }

    // Delivery
    const consigneeName = readName(formData.get("consigneeName"));
    if (!consigneeName) {
      return NextResponse.json(
        { error: "consigneeName is required (1-120 characters)" },
        { status: 400 }
      );
    }
    const consigneeSig = readSignatureFile(formData.get("consigneeSignature"));
    if (typeof consigneeSig === "string") {
      return NextResponse.json({ error: `consigneeSignature: ${consigneeSig}` }, { status: 400 });
    }

    const consigneeSignatureKey = await putDocument(
      Buffer.from(await consigneeSig.arrayBuffer()),
      { filename: "consignee-signature.png", contentType: "image/png", datePrefix }
    );

    const result = await withOrg(orgId, async (tx) => {
      const authority = await authorizeInspectionExecutionScope(
        tx,
        orgId,
        resolved.inspection,
        "Delivery",
        resolved.executionScope,
        clientMutationId
      );
      if (!authority.ok) {
        return {
          ok: false as const,
          reason: "execution_scope_conflict" as const,
          authorityReason: authority.reason,
        };
      }
      if (authority.replayed) {
        return { ok: true as const, replayed: true as const };
      }
      const res = await signDelivery(
        orgId,
        inspectionId,
        {
          consigneeName,
          consigneeSignatureKey,
          lat,
          lng,
          locationAt,
          locationAccuracyM,
          ip,
          userAgent,
          clientMutationId,
          conditionCapture,
          conditionNoDamageAt,
          declaredRemovedMarks,
          executionScope: resolved.executionScope,
        },
        tx
      );
      if (res.ok && !res.replayed) {
        await logAction(
          actor,
          {
            action: "loadInspection.sign",
            entityType: "LoadInspection",
            entityId: inspectionId,
            changes: {
              phase,
              consigneeName,
              ...reconciliationAuditFragment(
                declaredRemovedMarks,
                res.removedMarkIds ?? []
              ),
              ...(await attestationAudit(
                orgId,
                inspectionId,
                "Delivery",
                conditionNoDamageAt,
                attestationIsDeclared(conditionCapture),
                tx
              )),
            },
            route: "POST /api/inspect/sign",
            ip: ip ?? undefined,
            userAgent: userAgent ?? undefined,
          },
          tx
        );
      }
      return res;
    });
    if (!result.ok) {
      if (result.reason === "execution_scope_conflict") {
        const collision = result.authorityReason === "idempotency_collision";
        return NextResponse.json(
          {
            error: collision
              ? "This request ID was already used for different inspection authority."
              : "This inspection is no longer authorized by the current dispatch plan.",
            reason: collision ? "idempotency_collision" : result.reason,
            authorityReason: result.authorityReason,
          },
          { status: 409 }
        );
      }
      if (result.reason === "insufficient_evidence") {
        return NextResponse.json(
          {
            error: "Capture every required photo angle before signing.",
            missingAngles: result.missingAngles,
          },
          { status: 422 }
        );
      }
      return NextResponse.json({ error: "Already signed" }, { status: 409 });
    }
    if (!result.replayed) {
      await notifyOperatorDriverEvent(
        orgId,
        resolved.inspection.loadId,
        "Delivery inspection signed"
      );
    }
    return NextResponse.json({
      ok: true,
      status: "Completed",
      ...(result.replayed ? { replayed: true } : {}),
      ...(result.removedMarkIds?.length
        ? { conditionMarksRemoved: result.removedMarkIds }
        : {}),
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return NextResponse.json(
        { error: "This client mutation ID was already used for another signature." },
        { status: 409 }
      );
    }
    captureError(error, { scope: "api.inspect.sign" });
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}
