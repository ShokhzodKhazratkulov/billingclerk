/**
 * Shared ingestion for Telegram handlers and workers. Fetch original bytes,
 * parse and review-gate the source, then persist the document, Load and receipt.
 */
import {
  MAX_RATE_CONFIRMATION_PAGES,
  parseDocument,
  parseDocumentImages,
  type ImagePart,
} from "@/lib/ai/parse-document";
import { OPENROUTER_MAX_ALBUM_BYTES } from "@/lib/ai/openrouter";
import { settle, toCentsStrict } from "@/lib/money";
import { evaluateCustomerCreditForLoadTx } from "@/lib/credit-limit-server";
import { normalizeCompanyKeep } from "@/lib/driver-margin";
import { sha256Hex } from "@/lib/content-hash";
import { albumContentHash } from "@/lib/telegram/album-hash";
import { uploadDocumentBytes, createDocumentRow, parsedGrossCentsOrNull, type UploadedDocument } from "@/lib/documents";
import {
  verificationRequiresReview,
  verifyParsedClaims,
  verifyParsedClaimsAlbum,
  type VerificationSnapshot,
} from "@/lib/verification/verify-parse";
import type { ParsedDocument } from "@/lib/validation";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";
import { resolveCustomerId } from "@/lib/customer";
import { fetchWithTimeout } from "@/lib/fetch-timeout";
import {
  downloadTelegramFileBytes,
  fetchTelegramFilePath,
} from "@/lib/telegram/download-file";
import { scheduleLoadLaneResolution } from "@/lib/geocode-load-schedule";
import { syncLegacyLoadAggregateTx } from "@/lib/p6/legacy-sync";
import {
  normalizeVehicleCollection,
  parsedVehicleVerificationFields,
} from "@/lib/p6/vehicle-contract";
import { logAction, systemActor } from "@/lib/audit";
import { assertAutonomousParseCandidate } from "./parse-review";

/** Max accepted file size — matches the web upload route (10MB). */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const TELEGRAM_MESSAGE_TIMEOUT_MS = 10_000;
function telegramResponseTextBeforeAbort(
  response: Response,
  signal: AbortSignal
): Promise<string> {
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new Error("Telegram reply timed out"));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      void response.body?.cancel().catch(() => undefined);
      reject(signal.reason ?? new Error("Telegram reply timed out"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    response.text().then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

/** Run a v1.2 verification call defensively: verifyParsedClaims(Album) is TOTAL by
 *  contract, but a verification failure must NEVER block or fail the ingest (best-effort,
 *  same posture as storage). A throw → null snapshot ("couldn't check" — flags nothing).
 *  captureError so a regression that starts throwing is still VISIBLE in Sentry. */
async function safeVerify(
  run: () => Promise<VerificationSnapshot>
): Promise<VerificationSnapshot | null> {
  try {
    return await run();
  } catch (e) {
    captureError(e, { scope: "verification.ingest" });
    return null;
  }
}

/** P-DASH.0: parse an OCR date string ("YYYY-MM-DD") to a Date, or null if
 *  absent/unparseable — never store an Invalid Date. */
function parseDateOrNull(v: unknown): Date | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** P-DASH.0: coerce an OCR miles value (number or numeric string) to a non-neg
 *  integer, or null. Drops a 0/garbage so RPM (scoped to loads WITH miles) isn't
 *  polluted by a hallucinated zero. */
function parseMilesOrNull(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "string" ? parseInt(v.replace(/[^0-9]/g, ""), 10) : Math.trunc(Number(v));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Margin (company-keep %) for a bot-ingested load. The bot does NOT assign a
 * driver, so it cannot use a specific driver's margin — picking an arbitrary
 * "first driver" applied a random rate (and is plainly wrong once company
 * drivers (70%) and owner-operators (10%) coexist). Instead use a per-org
 * default stored in OrgConfig (key "default_company_keep"), falling back to the
 * Company-Driver default. The owner re-settles a bot load by assigning the real
 * driver in the dashboard, which recomputes via that driver's margin.
 */
async function getDriverMargin(orgId: string): Promise<number> {
  // OrgConfig is RLS-governed (P3) → read inside a short withOrg tx.
  const cfg = await withOrg(orgId, (tx) =>
    tx.orgConfig.findUnique({
      where: { orgId_key: { orgId, key: "default_company_keep" } },
      select: { value: true },
    })
  );
  // Range-validate against the settle() contract (audit #41): a stray "0" must
  // not silently zero-out driver pay, and "-5"/"150" must not fail every ingest.
  return normalizeCompanyKeep(cfg?.value);
}

/** Download a Telegram file by file_id using the bot token (no Context needed). */
export async function downloadByFileId(
  fileId: string
): Promise<{ buffer: Buffer; base64: string }> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN not set");
  const filePath = await fetchTelegramFilePath(
    `https://api.telegram.org/bot${token}/getFile?file_id=${fileId}`
  );
  // Longer deadline: this is the actual bytes (up to 10MB) — bounded, not open-ended.
  const buffer = await downloadTelegramFileBytes(
    `https://api.telegram.org/file/bot${token}/${filePath}`,
    MAX_FILE_BYTES
  );
  return { buffer, base64: buffer.toString("base64") };
}

/** One ingested page + the R2 upload result for it (null when storage is off or
 *  the write failed). filename/mimeType are per-page (an album's photos each get
 *  their own R2 key + Document row). */
interface IngestPage {
  filename: string;
  mimeType: string;
  buffer: Buffer;
  uploaded: UploadedDocument | null;
}

/**
 * The SHARED persistence core for BOTH the single-document and the album path:
 * given ONE parse result + an ordered list of ingested pages, write ONE Load
 * (+Financials), one Document row per stored page (parse snapshot stamped on the
 * FIRST page only — one comparand per album), and one IngestionLog. Extracted so
 * ingestDocument (1 page) and ingestAlbum (N pages) can NEVER drift on money,
 * customer resolution, needsReview folding, or the persisted field set.
 *
 * contentHash is passed IN (the caller derives it): for a single page it's the
 * page's own byte sha256 (unchanged); for an album it's albumContentHash (a
 * sha256 of the sorted member hashes) — both dedup via @@unique([orgId, contentHash]).
 */
async function persistParsedLoad(
  data: ParsedDocument,
  pages: IngestPage[],
  contentHash: string,
  source: string,
  orgId: string,
  // v1.2 LOCAL parse-verification snapshot for this document (single page or the whole
  // album, computed by the caller OUTSIDE any tx). Stamped on the FIRST stored page's
  // Document row (the one comparand), same grain as the parse snapshot. An explicit
  // gross/VIN `false` folds into needsReview. null → verification wasn't run/couldn't
  // be computed (never a failure — under-flag discipline).
  verification: VerificationSnapshot | null
): Promise<{ loadId: string; needsReview: boolean }> {
  // sourceDocumentKey = the FIRST stored page's key (compat: single path keeps its
  // one key; album picks page 1). Null when no page reached R2.
  const sourceDocumentKey: string | null = pages.find((p) => p.uploaded)?.uploaded?.key ?? null;

  // Company-cut margin from org config, integer cents. We do NOT trust an
  // AI-extracted driverPay — the configured margin is the source of truth.
  // toCentsStrict (audit #6): a grossRate that is PRESENT but unreadable/zero
  // throws MoneyError instead of silently booking a $0 load — this path is
  // autonomous (no human reviews the form), so the throw propagates to the cron
  // worker, which marks the job Failed + records lastError. Only a truly absent
  // grossRate (null/"") persists as 0. settle() still rejects negatives.
  const grossCents = toCentsStrict(data.grossRate);
  const margin = await getDriverMargin(orgId);
  const { grossRate, driverPay, netProfit } = settle(grossCents, margin);

  // Audit #6 (review follow-up): the COMMON garbage mode is the model returning
  // grossRate:null on a blurry scan (its prompt says "use null, don't invent") —
  // that passes validation and lands here as a legit-looking $0 load. Absent
  // doesn't throw (a rate-con can genuinely omit the rate), but it must never be
  // SILENT: flag needsReview and let the worker qualify its success reply.
  // v1.2: a LOCAL-verification explicit `false` (the claimed gross/VIN was searched
  // for in the doc's own text and NOT found) also flags needsReview — the parser's
  // number contradicts the paper. A null (couldn't check) never flags (under-flag).
  const needsReview = data.needsReview === true || grossCents === 0 || verificationRequiresReview(verification);

  // D1 snapshot: denormalized gross (cents) for the future verify-agent's cheap
  // compare. Derived via money.ts (parsedGrossCentsOrNull) — NULL, never 0, when
  // the extraction had no usable gross (C-5). Distinct from grossCents above,
  // which throws on garbage; the snapshot stays a soft NULL.
  const parsedGrossCents = parsedGrossCentsOrNull(data.grossRate);

  // Load, Financials, IngestionLog are RLS-governed (P3). Persist them together
  // in one withOrg(orgId) tx, AFTER the network parse/storage above (a withOrg tx
  // must not span those). The contentHash @@unique still throws P2002 inside the
  // tx on a re-forwarded identical file/album; that propagates to the cron worker.
  const load = await withOrg(orgId, async (tx) => {
    // P2: resolve (or create) the Customer for the parsed broker name → FK.
    // Phase 1a delivery gap: thread the OCR-parsed brokerEmail through too —
    // resolveCustomerId seeds it on create or fills it on a match whose email is
    // still empty (garbage/absent is dropped there, never blocks this autonomous
    // ingest path).
    const customerName = data.customerName ?? "Unknown";
    const broker = await resolveCustomerId(orgId, customerName, tx, data.brokerEmail);
    const customerId = broker?.id ?? null;
    // S2: BOT soft-flag — a load for a Blocked broker is still CREATED (never lose
    // a forwarded document / drop a rate-con), but flagged needsReview so the human
    // catches it (owner decision: book + flag, never reject). Fold into the existing
    // needsReview so the worker's reply already qualifies on it (no extra wiring).
    const brokerBlocked = broker?.status === "Blocked";
    // ACC-10 uses the same serialized server verdict as interactive booking.
    // Autonomous ingestion preserves the forwarded rate-con instead of dropping
    // it, but warn/block both become an explicit human-review condition.
    const creditDecision = broker
      ? await evaluateCustomerCreditForLoadTx(tx, {
          orgId,
          customerId: broker.id,
          newLoadCents: grossRate,
        })
      : null;
    const creditExceeded = creditDecision?.verdict === "warn" ||
      creditDecision?.verdict === "block";
    const needsReviewFinal = needsReview || brokerBlocked || creditExceeded;
    // P-DASH.0: OCR-extracted cockpit fields, persisted on the bot path too so a
    // bot-ingested load carries the same On-Time %/RPM/cycle-time inputs as a web
    // load. Includes the ACTUAL pickup/delivery dates off the rate-con (P-DASH.0
    // hardening) — previously dropped here, leaving cycle time uncomputable.
    const promisedDeliveryDate = parseDateOrNull(data.promisedDeliveryDate);
    const distanceMiles = parseMilesOrNull(data.distanceMiles);
    const pickupDate = parseDateOrNull(data.pickupDate);
    const deliveryDate = parseDateOrNull(data.deliveryDate);
    const normalizedVehicles = normalizeVehicleCollection({
      vehicles: data.vehicles,
      declaredVehicleCount: data.declaredVehicleCount,
      legacyVehicleCount: data.vehicleCount,
      legacyFields: { vehicleInfo: data.vehicleInfo, vin: data.vin },
      source: Array.isArray(data.vehicles) ? "ocr" : "legacy-flat",
      needsReview: needsReviewFinal,
    });
    const primaryVehicle = normalizedVehicles[0];
    const created = await tx.load.create({
      data: {
        orgId,
        status: "Pending",
        origin: data.origin ?? "Unknown",
        destination: data.destination ?? "Unknown",
        customerName,
        customerId,
        vehicleInfo: primaryVehicle.vehicleInfo,
        vin: primaryVehicle.rawVin,
        loadNumber: data.loadNumber ?? null,
        paymentTerms: data.paymentTerms ?? null,
        paymentMethod: data.paymentMethod ?? "BILL",
        sourceDocumentKey,
        contentHash,
        vehicleCount: normalizedVehicles.length,
        // Keep carrier identity, stop addresses and instructions from the source.
        ...(data.carrierMC ? { carrierMC: data.carrierMC } : {}),
        ...(data.originAddress ? { originAddress: data.originAddress } : {}),
        ...(data.destinationAddress ? { destinationAddress: data.destinationAddress } : {}),
        ...(data.specialInstructions ? { specialInstructions: data.specialInstructions } : {}),
        ...(promisedDeliveryDate ? { promisedDeliveryDate } : {}),
        // A number here came off the rate-con, so stamp provenance "stated" —
        // that is what stops the lane calculator from ever overwriting it.
        ...(distanceMiles != null ? { distanceMiles, milesSource: "stated" } : {}),
        ...(pickupDate ? { pickupDate } : {}),
        ...(deliveryDate ? { deliveryDate } : {}),
        // Audit #6: surface parse-pipeline doubt on the AUTONOMOUS path —
        // validation-failure fallback, or a $0 gross from an absent rate.
        // Column existed; nothing persisted it before.
        ...(needsReviewFinal ? { needsReview: true } : {}),
        financials: { create: { orgId, grossRate, driverPay, netProfit, invoiceStatus: "Pending" } },
      },
      select: { id: true, loadNumber: true, customerName: true, financials: { select: { grossRate: true } } },
    });
    await syncLegacyLoadAggregateTx(tx, orgId, created.id, {
      vehicles: normalizedVehicles,
    });
    // D1: one Document row per stored page (an album = N photos → N rows, each its
    // own R2 key + sha256, all loadId-linked, all kind "ratecon"). The parse
    // snapshot (parsedData/parsedGrossCents) is stamped on the FIRST stored page
    // ONLY — the verify comparand selector (newestParseBearingDoc) takes the newest
    // parse-BEARING doc, so N identical snapshots would be N identical comparands;
    // one snapshot per album keeps exactly one. Later pages carry needsReview but a
    // NULL parsedGrossCents (→ not a comparand). Rows only exist when R2 stored the
    // page (uploaded != null). documentId of the FIRST stored page stamps the
    // IngestionLog so its trace points at page 1.
    let documentId: string | null = null;
    let snapshotStamped = false;
    for (const page of pages) {
      if (!page.uploaded) continue;
      const isFirstStored = !snapshotStamped;
      const doc = await createDocumentRow(tx, {
        orgId,
        key: page.uploaded.key,
        sha256: page.uploaded.sha256,
        source: "telegram",
        // Telegram bot is the ratecon->create-load path — a ratecon BY CONSTRUCTION,
        // so it drives verification (checks.ts comparand eligibility keys off kind,
        // not source). Stamped explicitly so a NEW row is comparand-eligible (the
        // migration only backfilled pre-existing telegram rows).
        kind: "ratecon",
        mime: page.mimeType,
        sizeBytes: page.uploaded.sizeBytes,
        filename: page.filename,
        loadId: created.id,
        // ONE snapshot per album, on the first stored page (see block comment). The
        // v1.2 verification snapshot rides the SAME first-stored page — it describes
        // the one comparand; later pages carry no parse/verification snapshot.
        ...(isFirstStored
          ? { parsedData: data as object, parsedGrossCents, ...(verification ? { verification: verification as object } : {}) }
          : {}),
        needsReview: needsReviewFinal,
      });
      if (isFirstStored) {
        documentId = doc.id;
        snapshotStamped = true;
      }
    }
    await tx.ingestionLog.create({
      data: {
        orgId,
        source,
        rawText: "Document Parsed",
        parsedData: JSON.stringify(data),
        status: needsReviewFinal ? "NeedsReview" : "Processed",
        documentId,
      },
    });
    await logAction(
      systemActor(orgId, "telegram-ingest"),
      {
        action: "load.create.telegram",
        entityType: "Load",
        entityId: created.id,
        changes: {
          after: {
            loadNumber: created.loadNumber,
            vehicleCount: normalizedVehicles.length,
            needsReview: needsReviewFinal,
            storedPages: pages.filter((page) => page.uploaded !== null).length,
            ...(creditExceeded
              ? {
                  creditLimit: {
                    verdict: creditDecision.verdict,
                    exposureCents: creditDecision.exposureCents,
                    limitCents: creditDecision.limitCents,
                    overByCents: creditDecision.overByCents,
                    asOf: creditDecision.asOf,
                  },
                }
              : {}),
          },
        },
        route: "telegram rate-con ingestion",
      },
      tx
    );
    return { created, needsReview: needsReviewFinal };
  });

  // Automatic lane mileage when the rate-con didn't state it — same post-commit,
  // fire-and-forget shape as the web create path (lib/loads/create.ts). The bot
  // is the DOMINANT ingest route, so without this hook most loads would never
  // get miles and RPM would stay blank. Never awaited and never inside the tx:
  // the load is already saved, so a slow or dead provider can only mean "no
  // miles yet", never a failed ingest.
  // MapLibre prerequisite folded in: one SERIALIZED chain (miles backfill →
  // geocode) instead of two concurrent after() callbacks, so a single ingest
  // can never fire parallel Nominatim requests. backfillLoadMiles no-ops when
  // the rate-con stated miles.
  scheduleLoadLaneResolution(orgId, load.created.id);

  return { loadId: load.created.id, needsReview: load.needsReview };
}

/**
 * Parse a document buffer and persist a Load (+ Financials + IngestionLog).
 * Returns the created loadId. Money uses the canonical company-cut settle().
 */
export async function ingestDocument(
  base64: string,
  buffer: Buffer,
  mimeType: string,
  filename: string,
  source: string,
  // Required (P5): no "org_default" default. A silent fallback would let a
  // caller that forgets the tenant write a load into the wrong org. The cron
  // worker passes job.orgId; tsc enforces every caller supplies it.
  orgId: string
): Promise<{ loadId: string; needsReview: boolean }> {
  const data = await parseDocument(base64, mimeType);
  assertAutonomousParseCandidate(data);

  // v1.2 LOCAL verification (best-effort — worker context, so the latency is free).
  // Does the claimed gross/VIN appear in the doc's own readable text (pasted text
  // inherits this via text/plain; a digital PDF via its text layer; a photo/scanned PDF via
  // the unified OpenRouter/Gemini reader)? Runs OUTSIDE the tx. verifyParsedClaims
  // is TOTAL by contract, but wrap defensively (belt-and-suspenders, same posture as
  // storage): a verification failure must NEVER block or fail the ingest — a null
  // snapshot just means "couldn't check", which flags nothing (under-flag discipline).
  const verification = await safeVerify(() =>
    verifyParsedClaims({
      bytes: buffer,
      mime: mimeType,
      claims: {
        grossCents: parsedGrossCentsOrNull(data.grossRate),
        vin: data.vin ?? null,
        ...parsedVehicleVerificationFields({
          schemaVersion: data.schemaVersion,
          vehicles: data.vehicles,
          declaredVehicleCount: data.declaredVehicleCount,
          legacyVin: data.vin,
        }),
      },
    })
  );

  // Persist the original to R2 (best-effort — a storage failure must not block the
  // load; uploadDocumentBytes returns null and never throws). Runs OUTSIDE the
  // withOrg tx below (network op). The returned key still feeds Load.sourceDocumentKey
  // exactly as before (compat); the fuller Document row is written inside the tx.
  const uploaded = await uploadDocumentBytes(buffer, { orgId, filename, contentType: mimeType });

  // Content hash of the bytes — same dedup key as the web path. A re-forwarded
  // identical file hits @@unique([orgId, contentHash]) -> P2002, which the cron
  // worker treats as "already in ledger" (no dup load, no doubled AR). Reuse the
  // hash uploadDocumentBytes already computed when storage is on (one hash, one
  // meaning — it's the sha256 of the same stored bytes); recompute only when the
  // upload was skipped (storage unconfigured/failed).
  const contentHash = uploaded?.sha256 ?? sha256Hex(buffer);

  return persistParsedLoad(data, [{ filename, mimeType, buffer, uploaded }], contentHash, source, orgId, verification);
}

/** One member of a Telegram album (a rate-con photographed as 2-4 photos): the
 *  downloaded bytes + its per-page mime/filename. Page order = member order. */
export interface AlbumMember {
  base64: string;
  buffer: Buffer;
  mimeType: string;
  filename: string;
}

/**
 * Ingest a Telegram ALBUM (a rate-con photographed as 2-4 photos, arriving as N
 * album members) as ONE semantic document → ONE Load. Downloads are already done
 * by the caller (the worker); this (1) runs ONE multi-image parse over all pages,
 * (2) uploads each page to its own R2 key, (3) writes ONE Load + N Document rows,
 * with the parse snapshot on page 1 only. contentHash = albumContentHash (sha256
 * of the sorted member byte-hashes), so a re-forward of the SAME album (any member
 * order) dedups via the same P2002 "already in ledger" path a single file takes.
 * Throws on an empty album (the caller never claims one).
 */
export async function ingestAlbum(
  members: AlbumMember[],
  source: string,
  orgId: string
): Promise<{ loadId: string; needsReview: boolean }> {
  if (members.length === 0) throw new Error("ingestAlbum: empty album");
  if (members.length > MAX_RATE_CONFIRMATION_PAGES) {
    throw new Error(`ingestAlbum: at most ${MAX_RATE_CONFIRMATION_PAGES} pages are supported`);
  }
  if (members.some((member) => member.buffer.length > MAX_FILE_BYTES)) {
    throw new Error("ingestAlbum: each page must be at most 10MB");
  }
  const totalBytes = members.reduce((total, member) => total + member.buffer.length, 0);
  if (totalBytes > OPENROUTER_MAX_ALBUM_BYTES) {
    throw new Error("ingestAlbum: total album size must be at most 40MB");
  }

  // ONE parse for the whole album — all pages in a single model request so the
  // extractor reads the document across its photos and returns ONE object.
  const images: ImagePart[] = members.map((m) => ({ base64: m.base64, mimeType: m.mimeType }));
  const data = await parseDocumentImages(images);
  assertAutonomousParseCandidate(data);

  // v1.2 LOCAL verification for the WHOLE album (best-effort): read each page's text
  // and CONCATENATE before matching the ONE parse's claims — the rate/VIN can be
  // printed on any page. Worker context, so the per-page document-reader latency is off
  // the webhook path. Provider failure remains all-null/unverified. Runs OUTSIDE the tx, wrapped
  // defensively (safeVerify) so a verification failure never blocks the load.
  const verification = await safeVerify(() =>
    verifyParsedClaimsAlbum({
      pages: members.map((m) => ({ bytes: m.buffer, mime: m.mimeType })),
      claims: {
        grossCents: parsedGrossCentsOrNull(data.grossRate),
        vin: data.vin ?? null,
        ...parsedVehicleVerificationFields({
          schemaVersion: data.schemaVersion,
          vehicles: data.vehicles,
          declaredVehicleCount: data.declaredVehicleCount,
          legacyVin: data.vin,
        }),
      },
    })
  );

  // Upload every page to its OWN R2 key (best-effort per page — a page whose R2
  // write fails just gets no Document row; the load + other pages still land).
  // Runs OUTSIDE the withOrg tx (network). Order preserved = member/page order.
  const pages: IngestPage[] = await Promise.all(
    members.map(async (m) => ({
      filename: m.filename,
      mimeType: m.mimeType,
      buffer: m.buffer,
      uploaded: await uploadDocumentBytes(m.buffer, { orgId, filename: m.filename, contentType: m.mimeType }),
    }))
  );

  // Album dedup key: sha256 of the sorted per-page byte-hashes (order-independent
  // + deterministic — see album-hash.ts). Derived from the RAW bytes (sha256Hex),
  // NOT the R2 result, so it's stable even when storage is off (uploaded == null)
  // — the same album still dedups. One hash for the whole album → one Load.
  const contentHash = albumContentHash(members.map((m) => sha256Hex(m.buffer)));

  return persistParsedLoad(data, pages, contentHash, source, orgId, verification);
}

/** Send a plain-text Telegram message by chat id using the bot token (no
 *  Context). No parse_mode: every caller sends markup-free text, and a
 *  parse_mode would make Telegram 400 the whole message when a dynamic value
 *  (transcript, filename) contains a formatting character.
 *  Best-effort by contract (callers never depend on delivery), but a failure
 *  must be VISIBLE — a silently-dropped "load created" reply looks like a lost
 *  document to the dispatcher. Bounded, .ok-checked, captured, never thrown. */
export async function sendTelegramMessage(chatId: string, text: string): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return;
  try {
    const signal = AbortSignal.timeout(TELEGRAM_MESSAGE_TIMEOUT_MS);
    const res = await fetchWithTimeout(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
      timeoutMs: TELEGRAM_MESSAGE_TIMEOUT_MS,
      signal,
    });
    if (!res.ok) {
      const body = await telegramResponseTextBeforeAbort(res, signal);
      captureError(new Error(`Telegram sendMessage failed: ${res.status} ${body.slice(0, 1_000)}`), {
        scope: "telegram.sendMessage",
        extra: { chatId },
      });
    }
  } catch (e) {
    captureError(e, { scope: "telegram.sendMessage", extra: { chatId } });
  }
}
