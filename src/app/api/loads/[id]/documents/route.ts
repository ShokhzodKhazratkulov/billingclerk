/**
 * Load-attached documents (D2) — attach + list evidence on a load from the drawer.
 *
 *   GET  /api/loads/[id]/documents
 *     → this load's Document rows (id, filename, source, mime, sizeBytes,
 *       createdAt), org-scoped. Metadata only — no storage key leaves here; the
 *       download link is a separate query-string on this same route (?download=).
 *   GET  /api/loads/[id]/documents?download=<docId>
 *     → 302 to a short-lived presigned URL for that one doc, guarded by
 *       isOrgNamespacedKey (the fileKey IDOR guard — same posture as driver-docs).
 *   POST /api/loads/[id]/documents   (multipart {file})
 *     → verify the load is this org's, uploadDocumentBytes (R2, best-effort),
 *       parseDocument (v1.1, best-effort — a parse failure never fails the attach),
 *       createDocumentRow (source "manual-attach", loadId set, uploadedById from
 *       the session, + the parse snapshot when one landed). The client sends ONLY
 *       the file — never a storage key or a Document id (the server derives every
 *       pointer). Response carries `parsed: boolean` so the drawer can hint
 *       "checked" (snapshot landed) vs "stored only" (parse failed / provider off).
 *
 * Reuses /api/upload's 10MB cap + mime whitelist (kept in sync deliberately).
 * Thin route: auth gate → parse → withOrg work → return. admin|dispatcher may
 * attach (an ops act on a load); office roles may read. Driver evidence has its
 * own assignment-scoped inspection routes; office rate confirmations stay here.
 */
import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import {
  uploadDocumentBytes,
  createDocumentRow,
  parsedGrossCentsOrNull,
} from "@/lib/documents";
import { parseDocument } from "@/lib/ai/parse-document";
import {
  verificationRequiresReview,
  verifyParsedClaims,
  type VerificationSnapshot,
} from "@/lib/verification/verify-parse";
import type { ParsedDocument } from "@/lib/validation";
import { parseDocumentKind } from "@/lib/validation";
import { getDocumentUrl, isOrgNamespacedKey, isStorageConfigured } from "@/lib/storage";
import { captureError } from "@/lib/observe";
import { logAction } from "@/lib/audit";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { parsedVehicleVerificationFields } from "@/lib/p6/vehicle-contract";

// SAME size + mime limits as /api/upload (deliberately mirrored, not shared). v1.1
// parses the attached file, so this ops path now DOES spend AI money — it is gated
// by the SAME "upload" rate-limit bucket /api/upload uses (see the parse below).
// PDF/image only.
const ALLOWED_MIME: readonly string[] = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
];
const MAX_BYTES = 10 * 1024 * 1024; // 10MB

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const org = await requireRole(["admin", "dispatcher", "accountant", "readonly"]);
  if (org instanceof NextResponse) return org;
  const { id: loadId } = await params;
  if (!loadId) return NextResponse.json({ error: "load id required" }, { status: 400 });

  try {
    const load = await withOrg(org.orgId, (tx) => tx.load.findFirst({
      where: { id: loadId, orgId: org.orgId }, select: { id: true },
    }));
    if (!load) return NextResponse.json({ error: "Load not found" }, { status: 404 });
    const downloadId = new URL(request.url).searchParams.get("download");

    // ── Download one doc (302 → presigned URL) ─────────────────────────────────
    if (downloadId) {
      const doc = await withOrg(org.orgId, (tx) =>
        tx.document.findFirst({
          // Scope by doc id AND its load + org — a caller can't pull a doc that
          // isn't on this load, nor another org's (RLS is the DB backstop).
          where: { id: downloadId, orgId: org.orgId, loadId },
          select: { key: true },
        })
      );
      if (!doc || !doc.key) {
        return NextResponse.json({ error: "No file for this document" }, { status: 404 });
      }
      // Storage-pointer IDOR guard (audit #1): the row is org-scoped, the POINTER
      // is not — prove the key is in THIS org's bare documents namespace (segment
      // "", where uploadDocumentBytes writes) before minting a URL. Out-of-namespace
      // → 404 + captureError (integrity alarm, not a routine miss).
      if (!isOrgNamespacedKey(doc.key, org.orgId, "")) {
        captureError(new Error("load-document key outside org namespace"), {
          scope: "api.loads.documents.namespace",
          extra: { orgId: org.orgId, loadId, downloadId },
        });
        return NextResponse.json({ error: "No file for this document" }, { status: 404 });
      }
      // Native's authenticated transport refuses redirects so its session
      // cookie can never follow the object-storage hop. It obtains this URL
      // as JSON, then opens/downloads it without application credentials.
      const nativeDownload = new URL(request.url).searchParams.get("format") === "json";
      const signed = await getDocumentUrl(doc.key, nativeDownload ? 300 : 3600);
      if (nativeDownload) {
        const target = new URL(signed);
        if (target.protocol !== "https:" || target.username || target.password) {
          throw new Error("Document download target must be HTTPS without credentials");
        }
        return NextResponse.json({ url: signed }, {
          headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" },
        });
      }
      return NextResponse.redirect(signed, 302);
    }

    // ── List the load's docs (metadata only) ───────────────────────────────────
    const docs = await withOrg(org.orgId, (tx) =>
      tx.document.findMany({
        where: { orgId: org.orgId, loadId },
        orderBy: { createdAt: "desc" },
        select: { id: true, filename: true, source: true, kind: true, mime: true, sizeBytes: true, createdAt: true },
      })
    );
    return NextResponse.json({ documents: docs }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    captureError(error, { scope: "api.loads.documents.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to load documents" }, { status: 500 });
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;
  const { id: loadId } = await params;
  if (!loadId) return NextResponse.json({ error: "load id required" }, { status: 400 });

  // Fail EARLY + LOUD when storage is off — a 503 the UI shows, not a silent
  // metadata-less save (parity with the driver-docs upload route).
  if (!isStorageConfigured()) {
    return NextResponse.json(
      { error: "File storage isn't configured. Ask an admin to enable document uploads." },
      { status: 503 }
    );
  }

  try {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    if (!file) return NextResponse.json({ error: "No file provided" }, { status: 400 });
    // The user DECLARES the document type at attach (Ratecon vs Other evidence) —
    // a TYPE, never a pointer (no key/id from the client, C-storage-IDOR). FAIL-SAFE:
    // absent / unknown / garbage → "evidence" (never a comparand), so a load that a
    // POD is attached to is not falsely gross/VIN/route-verified. Only an explicit
    // "ratecon" makes the doc drive verification.
    const kind = parseDocumentKind(formData.get("kind"));
    if (!ALLOWED_MIME.includes(file.type)) {
      return NextResponse.json({ error: `Unsupported file type: ${file.type || "unknown"}` }, { status: 400 });
    }
    if (file.size > MAX_BYTES) {
      return NextResponse.json({ error: "File too large (max 10MB)" }, { status: 400 });
    }

    // Verify the load belongs to this org BEFORE spending an R2 write — a caller
    // can't attach to (or leak the existence of) another org's load. RLS backstops.
    const load = await withOrg(org.orgId, (tx) =>
      tx.load.findFirst({ where: { id: loadId, orgId: org.orgId }, select: { id: true, orderId: true } })
    );
    if (!load) return NextResponse.json({ error: "Load not found" }, { status: 404 });

    const buffer = Buffer.from(await file.arrayBuffer());
    // R2 write OUTSIDE the tx (network op). uploadDocumentBytes namespaces the key
    // to documents/${orgId}/... (segment "") — the same namespace the download
    // guard above asserts. Best-effort by contract, but storage is confirmed on
    // above, so a null here is a genuine write failure → 500 (the file wasn't
    // durably stored; don't record a Document row pointing at nothing).
    const uploaded = await uploadDocumentBytes(buffer, {
      orgId: org.orgId,
      filename: file.name,
      contentType: file.type,
    });
    if (!uploaded) {
      return NextResponse.json({ error: "Failed to store file. Try again." }, { status: 500 });
    }

    // v1.1: parse the attached file the SAME way /api/upload does, so a manually
    // attached ratecon lands with a parse snapshot the verify agent can compare
    // (gross/VIN/route). BEST-EFFORT (locked): a provider failure or unparseable
    // scan must NOT fail the durable attachment. A failed RATECON parse does,
    // however, remain explicitly reviewable on Document + Load/Order.
    // Every ALLOWED_MIME here (pdf/png/jpeg/webp) is a parse-accepted vision type,
    // so no mime is skipped; the try/catch is the sole gate. Runs OUTSIDE the tx
    // (the model call is a network op, like the R2 write). Same synchronous
    // latency tradeoff /api/upload already accepts.
    // Gate the AI spend on the SAME "upload" bucket /api/upload uses — v1.1's parse
    // makes this route incur model cost per attach, so an admin/dispatcher
    // (or a compromised session) looping the endpoint must be throttled exactly as the
    // ratecon-upload path is. Checked HERE (right before the spend), AFTER the cheap
    // mime/size/org guards, so a rejected bad request never burns rate-limit budget.
    // Fail-open by contract (rate-limit.ts): an Upstash outage never blocks an attach.
    const rl = await checkRateLimit("upload", org.orgId);
    if (!rl.ok) return rateLimitedResponse(rl);

    let parsed: ParsedDocument | null = null;
    let parseFailed = false;
    try {
      parsed = await parseDocument(buffer.toString("base64"), file.type);
    } catch (e) {
      captureError(e, { scope: "api.loads.documents.parse", extra: { orgId: org.orgId, loadId } });
      parsed = null;
      parseFailed = true;
    }

    // v1.2 LOCAL verification — RATECON docs ONLY (evidence docs skip entirely: a
    // POD/BOL/lumper receipt is not the load's rate comparand, so its printed numbers
    // must never drive verification — F1). Best-effort, never throws. Only run when a
    // parse actually landed (nothing to verify without claims). A tri-state snapshot;
    // an explicit `false` folds into BOTH the Document's needsReview AND the Load's
    // needsReview below — a null (couldn't check) never flags (under-flag discipline).
    let verification: VerificationSnapshot | null = null;
    if (parsed && kind === "ratecon") {
      verification = await verifyParsedClaims({
        bytes: buffer,
        mime: file.type,
        claims: {
          grossCents: parsedGrossCentsOrNull(parsed.grossRate),
          vin: parsed.vin ?? null,
          ...parsedVehicleVerificationFields({
            schemaVersion: parsed.schemaVersion,
            vehicles: parsed.vehicles,
            declaredVehicleCount: parsed.declaredVehicleCount,
            legacyVin: parsed.vin,
          }),
        },
      });
    }
    const needsReview =
      (kind === "ratecon" && parseFailed) ||
      parsed?.needsReview === true ||
      verificationRequiresReview(verification);

    // Write the Document row server-side, org-scoped from the session — the client
    // never names the key (that would be the cross-tenant IDOR). Row + audit share
    // one withOrg tx. When the parse landed, stamp the snapshot the verify agent
    // reads (parsedData + parsedGrossCents via money.ts's parsedGrossCentsOrNull +
    // the document-grain needsReview); a null parse writes none (storage-only).
    const doc = await withOrg(org.orgId, async (tx) => {
      if (load.orderId) {
        await tx.$queryRaw`
          SELECT id FROM "Order"
          WHERE id = ${load.orderId} AND "orgId" = ${org.orgId}
          FOR UPDATE
        `;
        await tx.$queryRaw`SELECT set_config('app.p6_canonical_write', 'on', true)`;
      }
      const created = await createDocumentRow(tx, {
        orgId: org.orgId,
        key: uploaded.key,
        sha256: uploaded.sha256,
        source: "manual-attach",
        // The declared type — "ratecon" (drives verification) or "evidence" (never a
        // comparand). Parse still ran above for both kinds (display/audit); only
        // kind==="ratecon" makes this doc a gross/VIN/route comparand (checks.ts).
        kind,
        mime: file.type,
        sizeBytes: uploaded.sizeBytes,
        filename: file.name,
        loadId,
        uploadedById: org.userId ?? null,
        // A failed ratecon parse is still a durable, source-linked review item.
        // Evidence documents keep storage-only behavior and do not flag the load.
        needsReview,
        ...(parsed
          ? {
              parsedData: parsed as object,
              parsedGrossCents: parsedGrossCentsOrNull(parsed.grossRate),
              // v1.2: stamp the ratecon verification snapshot (null for evidence /
              // no-parse) + OR an explicit-false into the Document's needsReview.
              ...(verification ? { verification: verification as object } : {}),
            }
          : {}),
      });
      // Any document-level uncertainty must reach the Load queue the UI reads.
      // Guard the false→true transition so this path never clears another flag.
      if (needsReview) {
        await tx.load.updateMany({
          where: { id: loadId, orgId: org.orgId, needsReview: false },
          data: { needsReview: true },
        });
        if (load.orderId) {
          await tx.order.update({
            where: { id: load.orderId },
            data: { needsReview: true },
          });
        }
      }
      await logAction(
        org,
        {
          action: "load.document.attach",
          entityType: "Load",
          entityId: loadId,
          changes: { after: { documentId: created.id, filename: file.name, source: "manual-attach", kind, parsed: parsed != null } },
          route: "POST /api/loads/[id]/documents",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return created;
    });

    // `parsed` tells the drawer whether a snapshot landed ("checked") vs the file
    // was stored only (parse failed / provider down).
    return NextResponse.json(
      { id: doc.id, parsed: parsed != null, needsReview },
      { status: 201 }
    );
  } catch (error) {
    captureError(error, { scope: "api.loads.documents.POST", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to attach document. Try again." }, { status: 500 });
  }
}
