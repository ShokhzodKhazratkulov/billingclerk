/**
 * D1 document substrate — the ONE writer for persisting an ingested original file
 * and its Document row. Consolidates the R2-write + snapshot logic the Telegram
 * bot (src/lib/telegram/ingest.ts) and the web upload route (src/app/api/upload)
 * previously each inlined (and drifted on). Two seams by design:
 *
 *   uploadDocumentBytes — the NETWORK write (R2). The caller runs it OUTSIDE any
 *     transaction (a tx must never span a network op). The helper uses only a
 *     short pre-write transaction to persist an exact-key cleanup intent. It is
 *     BEST-EFFORT: it returns null when storage is unconfigured or the write fails,
 *     so a storage outage never blocks load creation. The caller decides what to
 *     do with a null (skip the Document row, keep the load).
 *   createDocumentRow — the DB write, run INSIDE the caller's existing withOrg tx
 *     so it commits atomically with the Load/IngestionLog it belongs to.
 *
 * Money rule (C-5, AGENTS.md): parsedGrossCents is derived via money.ts, never
 * hand-rolled, and is NULL (not 0) when the extraction had no usable gross.
 */
import type { Prisma } from "@prisma/client";
import {
  createDocumentKey,
  deleteDocument,
  isOrgNamespacedKey,
  isStorageConfigured,
  putDocument,
} from "@/lib/storage";
import { toCentsStrict } from "@/lib/money";
import { sha256Hex } from "@/lib/content-hash";
import { captureError } from "@/lib/observe";
import {
  createStorageWriteIntent,
  resolveStorageWriteIntentInTx,
} from "@/lib/storage-write-intent";

/** Ingestion surface — matches the Document.source String union (schema.prisma). */
export type DocumentSource = "telegram" | "web-upload" | "email" | "manual-attach";

/** Document KIND — what the file IS (declared at attach/ingest), matches the
 *  Document.kind String union (schema.prisma). ONLY a "ratecon" is a verify comparand
 *  (checks.ts); "evidence" (POD/BOL/lumper/remittance) never is. */
export type DocumentKind = "ratecon" | "evidence";

/** Result of a successful R2 write. `sha256` is the hash of the STORED bytes (the
 *  same fingerprint the caller uses for Load.contentHash — one hash, one meaning);
 *  `sizeBytes` is the stored byte length. */
export interface UploadedDocument {
  key: string;
  sha256: string;
  sizeBytes: number;
}

/** Hard bound for the best-effort R2 receipt write. A stalled object-store
 * socket must not outlive the serverless work unit that is waiting on it. */
export const DOCUMENT_UPLOAD_TIMEOUT_MS = 20_000;

/**
 * Derive the denormalized gross (integer cents) for a Document snapshot from the
 * parse result's grossRate, WITHOUT re-implementing money math. Reuses money.ts's
 * toCentsStrict — the exact conversion ingest.ts already uses for the load's
 * settlement — but softens its throw-on-garbage/zero into NULL, because this is a
 * denormalized cache for a future verify-agent, not a settlement value:
 *   - a usable positive amount  → its cents
 *   - absent (null/undefined/"") → NULL  (toCentsStrict returns 0 there → NULL)
 *   - unreadable / zero          → NULL  (toCentsStrict throws → caught → NULL)
 * NULL means "no usable gross extracted" — NEVER 0 for unknown (C-5): a stored 0
 * would read as "extracted $0" and let a verify-agent silently pass a missing rate.
 */
export function parsedGrossCentsOrNull(
  grossRate: number | string | null | undefined
): number | null {
  try {
    const cents = toCentsStrict(grossRate);
    return cents > 0 ? cents : null; // 0 = absent (toCentsStrict's null/""→0 path)
  } catch {
    // MoneyError: present-but-unreadable, or a present zero. Snapshot has no usable
    // gross → NULL, so the verify-agent treats it as "unknown", not "$0".
    return null;
  }
}

/**
 * Persist an ORIGINAL document to R2. BEST-EFFORT by contract: returns null (never
 * throws) when storage is unconfigured or the write fails, so a storage outage
 * never blocks the load. The caller MUST run it OUTSIDE a withOrg tx (network op);
 * the helper itself persists one short intent before dispatch. The key is tenant-
 * namespaced (`documents/${orgId}/YYYY/MM/...`) via putDocument's datePrefix so
 * isOrgNamespacedKey validates it later; matches the pre-existing path on both
 * ingestion surfaces exactly.
 */
export async function uploadDocumentBytes(
  bytes: Buffer,
  opts: {
    orgId: string;
    filename?: string;
    contentType?: string;
    timeoutMs?: number;
  }
): Promise<UploadedDocument | null> {
  if (!isStorageConfigured()) return null;
  const sha256 = sha256Hex(bytes);
  let intendedKey: string | null = null;
  let putDispatched = false;
  try {
    const now = new Date();
    // Tenant-namespaced storage path (orgId/YYYY/MM) — one tenant's documents are
    // isolated in object storage and the key passes isOrgNamespacedKey (segment "").
    const datePrefix = `${opts.orgId}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    intendedKey = createDocumentKey({
      filename: opts.filename,
      datePrefix,
    });
    // The exact key must be durable before the external side effect. If the DB
    // cannot record this intent, no R2 write is attempted.
    await createStorageWriteIntent({
      orgId: opts.orgId,
      key: intendedKey,
      sha256,
    });
    const totalTimeoutMs = opts.timeoutMs ?? DOCUMENT_UPLOAD_TIMEOUT_MS;
    // Reserve the final quarter (capped at five seconds) for an exact-key
    // compensating delete if the PUT commits remotely but its acknowledgement
    // never reaches this process. The complete attempt stays within the caller's
    // one storage deadline instead of adding an unbounded cleanup phase.
    const cleanupReserveMs = Math.max(
      1,
      Math.min(5_000, Math.floor(totalTimeoutMs / 4))
    );
    const writeTimeoutMs = Math.max(1, totalTimeoutMs - cleanupReserveMs);
    putDispatched = true;
    const key = await putDocument(bytes, {
      filename: opts.filename,
      contentType: opts.contentType,
      datePrefix,
      key: intendedKey,
      signal: AbortSignal.timeout(writeTimeoutMs),
    });
    // sha256 of the STORED bytes — the SAME fingerprint the caller writes to
    // Load.contentHash (sha256Hex is the one hashing authority). Returned so the
    // caller can pass it straight into createDocumentRow without re-hashing.
    return { key, sha256, sizeBytes: bytes.length };
  } catch (e) {
    let compensated = false;
    if (putDispatched && intendedKey !== null) {
      try {
        await deleteDocument(
          intendedKey,
          AbortSignal.timeout(
            Math.max(
              1,
              Math.min(5_000, Math.floor((opts.timeoutMs ?? DOCUMENT_UPLOAD_TIMEOUT_MS) / 4))
            )
          )
        );
        compensated = true;
      } catch (cleanupError) {
        captureError(cleanupError, {
          scope: "documents.upload.uncertain_cleanup_failed",
          extra: { orgId: opts.orgId, sha256 },
        });
      }
    }
    captureError(e, {
      scope: "documents.upload",
      extra: { orgId: opts.orgId, sha256, compensated },
    });
    return null;
  }
}

/** Compensate an R2 upload whose tenant database receipt failed. */
export async function cleanupUploadedDocument(
  uploaded: UploadedDocument,
  orgId: string
): Promise<boolean> {
  if (!isOrgNamespacedKey(uploaded.key, orgId)) {
    captureError(new Error("Refused out-of-namespace upload cleanup"), {
      scope: "documents.cleanup.namespace",
      extra: { orgId, sha256: uploaded.sha256 },
    });
    return false;
  }
  try {
    await deleteDocument(
      uploaded.key,
      AbortSignal.timeout(DOCUMENT_UPLOAD_TIMEOUT_MS)
    );
    return true;
  } catch (error) {
    captureError(error, {
      scope: "documents.cleanup.failed",
      extra: { orgId, sha256: uploaded.sha256 },
    });
    return false;
  }
}

/**
 * Insert a Document row inside the caller's existing withOrg tx (RLS-governed).
 * The caller owns the tx so the Document commits atomically with the Load and
 * IngestionLog it accompanies. `parsedData` is the raw parse snapshot; derive
 * `parsedGrossCents` with parsedGrossCentsOrNull at the call site (it lives with
 * the money import there). loadId is nullable (web-upload persists the doc before
 * its load exists).
 */
export async function createDocumentRow(
  tx: Prisma.TransactionClient,
  input: {
    orgId: string;
    key: string;
    sha256: string;
    source: DocumentSource;
    // What the file IS — declared at attach/ingest. Only "ratecon" is a verify
    // comparand. Omitted → the DB DEFAULT 'evidence' applies (fail-safe: an
    // unstamped doc never becomes a comparand). Ingest callers pass "ratecon".
    kind?: DocumentKind;
    mime?: string | null;
    sizeBytes?: number | null;
    filename?: string | null;
    loadId?: string | null;
    parsedData?: Prisma.InputJsonValue;
    parsedGrossCents?: number | null;
    // v1.2 LOCAL parse-verification snapshot (verifyParsedClaims output) — a JSON
    // object stamped AFTER the parse: does the claimed gross/VIN literally appear in
    // the document's own readable text? Only set when a check was run; absent → the
    // column stays NULL (unknown, never a failure — same tri-state posture as the
    // fields inside it). Best-effort at every call site; never blocks the row.
    verification?: Prisma.InputJsonValue;
    needsReview?: boolean;
    uploadedById?: string | null;
    // D2: the inbound BrokerReply this attachment arrived on (source "email"
    // only; NULL for every other surface). Loose pointer, onDelete SetNull.
    brokerReplyId?: string | null;
  }
): Promise<{ id: string }> {
  const document = await tx.document.create({
    data: {
      orgId: input.orgId,
      key: input.key,
      sha256: input.sha256,
      source: input.source,
      // Only set kind when the caller declared one; an absent key lets the DB
      // DEFAULT 'evidence' apply (fail-safe — an unstamped doc never comparands).
      ...(input.kind !== undefined ? { kind: input.kind } : {}),
      mime: input.mime ?? null,
      sizeBytes: input.sizeBytes ?? null,
      filename: input.filename ?? null,
      loadId: input.loadId ?? null,
      brokerReplyId: input.brokerReplyId ?? null,
      // Prisma rejects `undefined` differently from an absent key; only set the
      // JSON column when a snapshot was actually captured.
      ...(input.parsedData !== undefined ? { parsedData: input.parsedData } : {}),
      // v1.2 verification JSON — same "only when present" rule (absent → NULL column).
      ...(input.verification !== undefined ? { verification: input.verification } : {}),
      parsedGrossCents: input.parsedGrossCents ?? null,
      needsReview: input.needsReview ?? false,
      uploadedById: input.uploadedById ?? null,
    },
    select: { id: true },
  });
  // Receipt + intent resolution are one tenant transaction. A rollback keeps
  // the intent available for the stale-key reconciler.
  await resolveStorageWriteIntentInTx(tx, input.orgId, input.key);
  return document;
}
