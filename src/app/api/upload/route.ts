import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { parseDocument } from "@/lib/ai/parse-document";
import {
  cleanupUploadedDocument,
  uploadDocumentBytes,
  createDocumentRow,
  parsedGrossCentsOrNull,
  type UploadedDocument,
} from "@/lib/documents";
import { verificationRequiresReview, verifyParsedClaims } from "@/lib/verification/verify-parse";
import { withOrg } from "@/lib/with-org";
import { sha256Hex } from "@/lib/content-hash";
import { captureError } from "@/lib/observe";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { parsedVehicleVerificationFields } from "@/lib/p6/vehicle-contract";
import { clientIp } from "@/lib/client-ip";
import { logAction } from "@/lib/audit";
import { parsedDocumentQuality } from "@/lib/ingestion/parsed-document-normalization";

export async function POST(request: NextRequest) {
  // requireOrgSession (not bare requireSession): we need the caller's org to
  // namespace the stored document, so one tenant's uploads never share a
  // storage path with another's.
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;

  // Strict limit — every call here spends AI money. Keyed per org.
  const rl = await checkRateLimit("upload", org.orgId);
  if (!rl.ok) return rateLimitedResponse(rl);

  let uploaded: UploadedDocument | null = null;
  let documentReceiptPersisted = false;
  try {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;

    if (!file) {
      return NextResponse.json({ error: "No file provided" }, { status: 400 });
    }

    // Validate file type (limit to things AI can process well)
    const allowedTypes = [
      "application/pdf",
      "image/png",
      "image/jpeg",
      "image/webp",
      "text/plain",
      "text/csv",
    ];

    if (!allowedTypes.includes(file.type)) {
      return NextResponse.json(
        { error: `Unsupported file type: ${file.type}` },
        { status: 400 }
      );
    }

    // Max file size: 10MB
    if (file.size > 10 * 1024 * 1024) {
      return NextResponse.json(
        { error: "File too large (Max 10MB)" },
        { status: 400 }
      );
    }

    // Convert the file to base64 for the shared OpenRouter/Gemini parser.
    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);
    const base64Data = buffer.toString("base64");

    // Persist the ORIGINAL document to R2 (best-effort — a storage outage must not
    // block parsing; uploadDocumentBytes returns null and never throws). The key +
    // sha256 are returned to the client: the key round-trips into POST /api/loads
    // (namespace-guarded there) as Load.sourceDocumentKey, and sha256 is the dedup
    // contentHash the client sends back on save. Runs OUTSIDE any tx (network op).
    uploaded = await uploadDocumentBytes(buffer, {
      orgId: org.orgId,
      filename: file.name,
      contentType: file.type,
    });
    // Fingerprint of the uploaded bytes — from the upload when storage is on, else
    // computed directly so dedup still works with storage off (parity with before).
    const contentHash = uploaded?.sha256 ?? sha256Hex(buffer);

    // Parse via the shared pipeline (same logic the Telegram bot uses).
    const parsedData = await parseDocument(base64Data, file.type);

    // v1.2 LOCAL verification (best-effort, never throws): does the gross/VIN the parser
    // claimed literally appear in the document's OWN readable text (the pasted text,
    // a digital PDF's text layer, or OCR)? Zero model cost. A tri-state snapshot; an
    // explicit `false` (searched + absent) folds into the Document's needsReview
    // below — a null (couldn't check) never flags anything (under-flag discipline).
    const verification = await verifyParsedClaims({
      bytes: buffer,
      mime: file.type,
      claims: {
        grossCents: parsedGrossCentsOrNull(parsedData.grossRate),
        vin: parsedData.vin ?? null,
        ...parsedVehicleVerificationFields({
          schemaVersion: parsedData.schemaVersion,
          vehicles: parsedData.vehicles,
          declaredVehicleCount: parsedData.declaredVehicleCount,
          legacyVin: parsedData.vin,
        }),
      },
    });
    const verifyMismatch = verification.grossConfirmed === false || verification.vinConfirmed === false;
    const verifyNeedsReview = verificationRequiresReview(verification);
    const needsReview = parsedData.needsReview === true || verifyNeedsReview;
    const parserQuality = parsedDocumentQuality(parsedData);
    const qualityIssueCodes = [
      ...(parserQuality?.issueCodes ?? []),
      ...(verifyMismatch ? ["CLAIM_VERIFICATION_FAILED" as const] : []),
      ...(verification.reviewRequired ? ["AI_VERIFICATION_REQUIRES_REVIEW" as const] : []),
    ];
    // The client and persisted extraction must agree with the Document flag. A
    // local claim-verification failure used to flag only the hidden Document row
    // while returning `needsReview:false` to the review form.
    const resolvedParsedData = needsReview && parsedData.needsReview !== true
      ? { ...parsedData, needsReview: true }
      : parsedData;
    const responseQuality = {
      status: needsReview ? "needs_review" as const : "ready" as const,
      score: parserQuality?.score ?? null,
      maxScore: parserQuality?.maxScore ?? null,
      issueCodes: [...new Set(qualityIssueCodes)],
    };

    // D1: when the original was stored, record the Document row NOW (loadId NULL —
    // the load doesn't exist until the user saves; POST /api/loads links it by key)
    // plus an IngestionLog row, closing the "IngestionLog empty for web loads"
    // parity gap (the bot has always logged; the web path never did). Both live in
    // one withOrg tx (RLS-governed). When storage succeeded this receipt is a hard
    // hand-off gate: the key cannot cross into load creation until the transaction
    // commits. Storage-unavailable remains the existing manual-safe, keyless path.
    documentReceiptPersisted = uploaded == null;
    if (uploaded) {
      // Preserve the successful upload across the async transaction callback.
      // `uploaded` is mutable for the outer cleanup path, so TypeScript cannot
      // retain this branch's narrowing inside the closure.
      const persistedUpload = uploaded;
      try {
        await withOrg(org.orgId, async (tx) => {
          const doc = await createDocumentRow(tx, {
            orgId: org.orgId,
            key: persistedUpload.key,
            sha256: persistedUpload.sha256,
            source: "web-upload",
            // Web-upload is the ratecon->create-load path — a ratecon BY CONSTRUCTION,
            // so it drives verification (checks.ts comparand eligibility keys off kind,
            // not source). Stamped explicitly so a NEW row is comparand-eligible (the
            // migration only backfilled pre-existing web-upload rows).
            kind: "ratecon",
            mime: file.type,
            sizeBytes: persistedUpload.sizeBytes,
            filename: file.name,
            loadId: null, // linked at POST /api/loads by key (server-side)
            parsedData: resolvedParsedData as object,
            parsedGrossCents: parsedGrossCentsOrNull(resolvedParsedData.grossRate),
            // v1.2: stamp the verification snapshot + OR an explicit-false into the
            // Document's needsReview (a null never flags — under-flag discipline).
            verification: verification as object,
            needsReview,
            uploadedById: org.userId ?? null,
          });
          await tx.ingestionLog.create({
            data: {
              orgId: org.orgId,
              source: "web-upload",
              rawText: "Document Parsed",
              parsedData: JSON.stringify(resolvedParsedData),
              status: needsReview ? "NeedsReview" : "Processed",
              documentId: doc.id,
            },
          });
          // Receipt shares the Document + IngestionLog transaction. Never put
          // the filename, parsed payload, source bytes, VIN, rates, addresses,
          // or storage key in AuditLog: this is an operator-action receipt, not
          // a second copy of the uploaded document.
          await logAction(
            org,
            {
              action: "document.webUpload.persist",
              entityType: "Document",
              entityId: doc.id,
              changes: {
                after: {
                  source: "web-upload",
                  kind: "ratecon",
                  mimeType: file.type,
                  sizeBytes: persistedUpload.sizeBytes,
                  needsReview,
                  parseQuality: responseQuality,
                },
              },
              route: "POST /api/upload",
              ip: clientIp(request),
              userAgent: request.headers.get("user-agent") ?? undefined,
            },
            tx
          );
        });
        documentReceiptPersisted = true;
      } catch (e) {
        captureError(e, { scope: "api.upload.document", extra: { orgId: org.orgId } });
      }
    }

    // R2 success without the tenant-scoped Document/IngestionLog receipt is not
    // a usable source document. Returning that orphan key would let the later
    // load-create request claim evidence the database never recorded. Fail this
    // upload honestly and force a clean retry; never expose the orphan key.
    if (!documentReceiptPersisted) {
      const cleanedUp = uploaded
        ? await cleanupUploadedDocument(uploaded, org.orgId)
        : true;
      if (!cleanedUp) {
        captureError(new Error("Uploaded rate confirmation requires storage cleanup"), {
          scope: "api.upload.cleanup_required",
          extra: { orgId: org.orgId, sha256: uploaded?.sha256 },
        });
      }
      return NextResponse.json(
        {
          success: false,
          error: "The document was parsed, but its source receipt could not be recorded. Please upload it again.",
          documentKey: null,
        },
        { status: 503 }
      );
    }

    return NextResponse.json({
      success: true,
      message: needsReview
        ? "Sheet parsed, but some details need review before saving."
        : "Sheet parsed and ready for review.",
      data: resolvedParsedData,
      quality: responseQuality,
      documentKey: uploaded?.key ?? null, // storage key of the persisted original (null if storage off)
      contentHash, // dedup fingerprint of the uploaded bytes
    });

  } catch (error) {
    // Every successful object-store write must end in either a committed
    // tenant-scoped Document receipt or a compensating delete. Parser/provider,
    // verification, and response-assembly failures all occur after upload and
    // used to strand sensitive originals outside DB retention.
    if (uploaded && !documentReceiptPersisted) {
      const cleanedUp = await cleanupUploadedDocument(uploaded, org.orgId);
      if (!cleanedUp) {
        captureError(new Error("Uploaded rate confirmation requires storage cleanup"), {
          scope: "api.upload.cleanup_required",
          extra: { orgId: org.orgId, sha256: uploaded.sha256 },
        });
      }
    }
    // Full detail (provider status, message, stack) goes to Sentry/logs; the
    // client gets a generic line — AI-provider errors leak model/config info.
    captureError(error, { scope: "api.upload.POST", extra: { orgId: org.orgId } });
    return NextResponse.json(
      { error: "Failed to parse document. Try again, or enter the load manually." },
      { status: 500 }
    );
  }
}
