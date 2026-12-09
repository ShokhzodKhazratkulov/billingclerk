/**
 * Object storage for uploaded source documents (rate-cons, BOLs, dispatch
 * sheets). Backed by Cloudflare R2 via the S3-compatible API, so swapping to
 * any S3 provider is just an endpoint/credential change — no call-site edits.
 *
 * Storing the ORIGINAL document gives an audit trail: before this, the web
 * upload route parsed the file in memory and discarded it, leaving no record of
 * what was actually ingested. Keep the original; reference it from the load.
 *
 * Required env (see .env.example):
 *   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET
 *   R2_PUBLIC_BASE_URL (optional — public bucket / custom domain for read URLs)
 *   R2_ENDPOINT (optional, local/dev only — see resolveEndpoint below)
 *   HAULSPAN_ALLOW_R2_ENDPOINT_OVERRIDE (opt-in for R2_ENDPOINT under
 *     NODE_ENV=production; never unlocks VERCEL_ENV=production)
 */
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

let _client: S3Client | null = null;

/** Whether storage is configured. Callers should degrade gracefully if not. */
export function isStorageConfigured(): boolean {
    return Boolean(
        process.env.R2_ACCOUNT_ID &&
        process.env.R2_ACCESS_KEY_ID &&
        process.env.R2_SECRET_ACCESS_KEY &&
        process.env.R2_BUCKET
    );
}

/**
 * R2_ENDPOINT points the S3 client at a local stub (MinIO) instead of R2, so a
 * local gate server can exercise a real object-store round trip (a signature
 * PNG actually landing somewhere, then read back) without live R2 credentials
 * or a call that leaves the machine. It is a local escape hatch, never a
 * production code path, so it is refused on BOTH production signals:
 *
 *  - VERCEL_ENV === "production" — the deployed TMS. Unconditional: no opt-in
 *    unlocks it, because there is no legitimate reason for production traffic
 *    to write customer documents into a stub.
 *  - NODE_ENV === "production" — a self-hosted or containerised runtime, which
 *    has no VERCEL_ENV at all and would otherwise honor a stray var silently.
 *    Escapable ONLY by setting HAULSPAN_ALLOW_R2_ENDPOINT_OVERRIDE="1", so a
 *    deliberate container-against-MinIO gate stays possible and an accident
 *    does not.
 *
 * Any honored override logs ONE warning line (this runs once per process: the
 * S3Client it configures is cached in `_client`), so a preview deploy carrying
 * a stray R2_ENDPOINT is visible in its own logs instead of quietly writing
 * documents somewhere nobody looks.
 *
 * When R2_ENDPOINT is unset (every real deployment today), the endpoint and
 * forcePathStyle are byte-identical to before this function existed.
 */
function resolveEndpoint(): { endpoint: string; forcePathStyle: boolean } {
    const override = process.env.R2_ENDPOINT;
    if (override) {
        if (process.env.VERCEL_ENV === "production") {
            throw new Error(
                "R2_ENDPOINT is set but refused: this override is a local-gate-only escape hatch and must never be used when VERCEL_ENV=production."
            );
        }
        const optedIn = process.env.HAULSPAN_ALLOW_R2_ENDPOINT_OVERRIDE === "1";
        if (process.env.NODE_ENV === "production" && !optedIn) {
            throw new Error(
                "R2_ENDPOINT is set but refused: NODE_ENV=production. This override is a local-gate-only escape hatch; set HAULSPAN_ALLOW_R2_ENDPOINT_OVERRIDE=\"1\" only for a deliberate self-hosted gate run."
            );
        }
        console.warn(
            `[storage] R2_ENDPOINT override active: object storage points at ${override} instead of R2 ` +
            `(VERCEL_ENV=${process.env.VERCEL_ENV ?? "unset"}, NODE_ENV=${process.env.NODE_ENV ?? "unset"}` +
            `${optedIn ? ", HAULSPAN_ALLOW_R2_ENDPOINT_OVERRIDE=1" : ""}). ` +
            "A deployed environment should not set this."
        );
        // MinIO (and most S3-alikes run locally) address a bucket as a path
        // segment, not as a subdomain of the endpoint host the way R2's
        // default virtual-hosted addressing does.
        return { endpoint: override, forcePathStyle: true };
    }
    return {
        endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
        forcePathStyle: false,
    };
}

function client(): S3Client {
    if (!isStorageConfigured()) {
        throw new Error("Object storage is not configured (R2_* env vars missing).");
    }
    if (!_client) {
        const { endpoint, forcePathStyle } = resolveEndpoint();
        _client = new S3Client({
            region: "auto",
            endpoint,
            forcePathStyle,
            credentials: {
                accessKeyId: process.env.R2_ACCESS_KEY_ID!,
                secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
            },
        });
    }
    return _client;
}

/**
 * Mint the intended storage key before dispatching a write. Keeping this step
 * separate lets callers retain the exact key when S3 commits remotely but the
 * client times out before receiving the acknowledgement.
 */
export function createDocumentKey(opts: {
    filename?: string;
    datePrefix: string;
}): string {
    const safeName = (opts.filename || "document")
        .replace(/[^a-zA-Z0-9._-]/g, "_")
        .slice(-80);
    // Caller passes a date prefix (no Date.now() here — keeps this pure/testable).
    // Key unguessability is a SECURITY property, not cosmetic: the random segment
    // is the only entropy protecting a stored object in a SHARED bucket where
    // getDocumentUrl mints a presigned URL for whatever key it's handed (audit
    // #33). Math.random() is not a CSPRNG — a tenant who observes several of its
    // own keys can narrow the generator state and predict another's. randomUUID()
    // (node:crypto, no new dependency) is a CSPRNG.
    const rand = randomUUID();
    return `documents/${opts.datePrefix}/${rand}-${safeName}`;
}

/**
 * Upload a document and return its storage key. Keys are namespaced by date so
 * the bucket stays browsable: documents/YYYY/MM/<random>-<safe-name>.
 * A caller may pre-mint `key` so an ambiguous post-dispatch failure can still
 * be compensated with an exact delete.
 */
export async function putDocument(
    bytes: Uint8Array | Buffer,
    opts: {
        filename?: string;
        contentType?: string;
        datePrefix: string;
        key?: string;
        signal?: AbortSignal;
    }
): Promise<string> {
    const key = opts.key ?? createDocumentKey(opts);
    await client().send(
        new PutObjectCommand({
            Bucket: process.env.R2_BUCKET!,
            Key: key,
            Body: bytes,
            ContentType: opts.contentType || "application/octet-stream",
        }),
        opts.signal ? { abortSignal: opts.signal } : undefined
    );
    return key;
}

/**
 * Resolve a readable URL for a stored key. Uses the public base URL when the
 * bucket is public; otherwise returns a short-lived presigned URL.
 */
export async function getDocumentUrl(key: string, expiresInSeconds = 3600): Promise<string> {
    const base = process.env.R2_PUBLIC_BASE_URL;
    if (base) {
        return `${base.replace(/\/$/, "")}/${key}`;
    }
    return getSignedUrl(
        client(),
        new GetObjectCommand({ Bucket: process.env.R2_BUCKET!, Key: key }),
        { expiresIn: expiresInSeconds }
    );
}

/**
 * Read a stored object as a Node stream for server-side packaging. Unlike
 * getDocumentUrl, this never exposes a signed URL to the caller. Callers MUST
 * validate the key with isOrgNamespacedKey before passing it here.
 */
export async function getDocumentStream(
    key: string,
    signal?: AbortSignal
): Promise<Readable> {
    const output = await client().send(
        new GetObjectCommand({ Bucket: process.env.R2_BUCKET!, Key: key }),
        signal ? { abortSignal: signal } : undefined
    );
    if (!(output.Body instanceof Readable)) {
        throw new Error("Object storage returned no readable body.");
    }
    return output.Body;
}

/** Delete one already-resolved object key (used only for compensating cleanup). */
export async function deleteDocument(
    key: string,
    signal?: AbortSignal
): Promise<void> {
    await client().send(
        new DeleteObjectCommand({ Bucket: process.env.R2_BUCKET!, Key: key }),
        signal ? { abortSignal: signal } : undefined
    );
}

/**
 * Assert a stored key lives in the CALLER's org namespace before it's ever handed
 * to getDocumentUrl (audit #1 — the fileKey IDOR). Row-scope ≠ pointer-scope: a
 * Load row can be scoped to org-B while its fileKey points at org-A's object in
 * this shared bucket, so serving/writing a key requires proving the key itself
 * belongs to this tenant, not just the row.
 *
 * Every key is minted by putDocument as `documents/${datePrefix}/...`. The org id
 * appears at a surface-specific position inside datePrefix:
 *   - web /api/upload + telegram ingest → `documents/${orgId}/...`      (segment "")
 *   - driver-docs upload                → `documents/driver-docs/${orgId}/...` (DriverDocument, retired; client stopped selecting it in release 1 (PR #435), table dropped in release 2 migration 20260829160000 — stray R2 objects under this prefix may still exist)
 *   - compliance docs upload            → `documents/compliance-docs/${orgId}/...` (ComplianceDocVersion, FND-1)
 *   - roadside report scans             → `documents/roadside-reports/${orgId}/...` (RoadsideInspection.reportFileKey, SAF-5)
 *   - org logo                          → `documents/org-branding/${orgId}/...`
 *   - inspection photos + signatures    → `documents/inspections/${orgId}/...`
 *   - claim repair invoices            → `documents/claims/${orgId}/...` (ClaimDamageLink.repairInvoiceFileKey, SAF-4a)
 *   - factor NOA stamps                → `documents/factors/${orgId}/...` (Factor.noaStampFileKey, ACC-5)
 * so callers pass the segment between `documents/` and `${orgId}` (default "" for
 * the bare web-upload namespace). The trailing "/" is required so a prefix can't
 * match a sibling org whose id merely starts with this one.
 *
 * Pure + total: returns false (never throws) for null/empty, a traversal or URL
 * delimiter attempt, or any out-of-namespace pointer — the caller turns false
 * into a 404 + captureError (an out-of-namespace pointer in the DB is a
 * data-integrity alarm, not a routine miss). Percent escapes are never present
 * in server-minted keys and are refused wholesale: URL construction can
 * canonicalize `%2e%2e` into `..` after this check and otherwise escape the
 * tenant prefix (C-6).
 */
export function isOrgNamespacedKey(
    key: string | null | undefined,
    orgId: string,
    segment = ""
): boolean {
    if (!key || !orgId) return false;
    // Server-minted keys contain none of these URL/path delimiters. Refuse them
    // before the prefix check so a later URL parser/CDN cannot reinterpret an
    // encoded dot segment, a backslash, query, or fragment as navigation.
    if (/[\\%?#]/.test(key)) return false;
    // Refuse actual path-navigation segments without rejecting safe filenames
    // such as `message..eml`. Object keys are slash-delimited; a dot sequence
    // embedded inside one segment cannot change the tenant prefix.
    if (key.split("/").some((part) => part === "." || part === "..")) return false;
    const prefix = segment
        ? `documents/${segment}/${orgId}/`
        : `documents/${orgId}/`;
    return key.startsWith(prefix);
}
