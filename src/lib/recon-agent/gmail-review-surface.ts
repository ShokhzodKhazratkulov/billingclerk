/**
 * Connected Gmail intake's collection-first review
 * surfacing write, split from the Gmail message intake orchestrator
 * is pinned at the LOC ceiling in `scripts/check-loc.mjs`'s ALLOWLIST, and
 * this is the file's only direct `AgentAction` write site — extracting it
 * both pays for the ceiling and gives the projection dual-write its own
 * small, reviewable home).
 *
 * SERVER-ONLY: db/with-org/documents. Never import from a client bundle (C-8).
 *
 * `Relevance` is imported TYPE-ONLY from `./gmail-message-intake.ts` (erased at compile
 * time — see `@/lib/needs-attention/registry.ts`'s docstring for the same
 * pattern) so this module does not create a runtime edge back into
 * the intake module, which imports `surfaceNeedsReview` from here.
 */
import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { ParsedMail } from "mailparser";
import { withOrg } from "@/lib/with-org";
import { sha256Hex } from "@/lib/content-hash";
import { uploadDocumentBytes, createDocumentRow } from "@/lib/documents";
import {
  hasCsvAttachment,
  hasRemitNamedPdf,
  hasRemittanceShapedAttachment,
} from "@/lib/recon-agent/attachment-shape";
import {
  RECON_SOURCE_AGENT,
  RECON_MESSAGE_SOURCE_TYPE,
  RECON_NEEDS_REVIEW_ACTION,
  RECON_DOCUMENT_ENTITY_TYPE,
} from "@/lib/recon-agent/constants";
import { upsertInboxItem } from "@/lib/inbox/producers";
import { inboxDedupeKey } from "@/lib/inbox/contract";
import { inboxProposalHash } from "@/lib/inbox/fingerprint";
import type { Relevance } from "@/lib/recon-agent/gmail-message-intake";

/**
 * THE RUN-STABLE EMAIL KEY, BOUNDED WITHOUT BECOMING AMBIGUOUS.
 *
 * A bare `.slice(0, 190)` — which is what this code did — is a real collision:
 * two Message-IDs sharing a 190-character prefix map to ONE key, so the second
 * email's card is swallowed as "already carded" and the collection-first
 * invariant quietly fails.
 * Long ids are not hypothetical here: several ESPs emit
 * `<uuid.uuid.uuid@long.host.name>`.
 *
 * Truncating AFTER `encodeSeg` would be worse still: it could cut a `%3A` escape
 * in half and produce a key that no longer decodes to anything.
 *
 * So: keep a readable prefix AND a digest of the WHOLE id. Two different ids can
 * only collide if they share both the prefix and a SHA-256 prefix, which is the
 * bound the rest of this repo already accepts for content identity. The result
 * is injective in practice, fixed-width, and still greppable in a `psql` dump.
 */
export function boundedStableKey(raw: string): string {
  if (raw.length <= STABLE_KEY_PREFIX_CHARS) return raw;
  const digest = createHash("sha256").update(raw, "utf8").digest("hex").slice(0, 16);
  return `${raw.slice(0, STABLE_KEY_PREFIX_CHARS)}~${digest}`;
}

/** Prefix kept verbatim; the digest adds 17 more, so the key is ≤ 167 chars —
 *  comfortably inside the 190 the legacy column budgeted for. */
const STABLE_KEY_PREFIX_CHARS = 150;

/**
 * The COLLECTION-FIRST fallback: an email passed the relevance net but its blobs
 * extracted ZERO PaymentEvidence rows. Persist the raw email as a Document (source
 * "email") so the original is always retrievable, then create ONE `recon_needs_review`
 * AgentAction card referencing that Document — so the owner sees the email in the Recon
 * tab and nothing the Gmail API accepted is silently dropped. Best-effort R2 write (a storage
 * outage still leaves a card, with a null docId). Returns true when a card was created.
 *
 * PRE-ARCHIVED documentId (provenance PR): the caller now archives the raw email ONCE on the
 * success path (archiveEmailOnce) and threads its id here so the SAME Document is reused —
 * no second upload/Document per email. `preArchivedDocumentId` is that id (or null when the
 * best-effort archive failed); on null we fall back to the internal upload so a needs-review
 * card still carries a source doc whenever storage is up.
 *
 * PROJECTION DUAL-WRITE (PROJECTION_STRATEGY_BRIEF.md row 19, strategy A / create) — the
 * insert sits INSIDE the SAME savepoint as the `AgentAction` create below, so a concurrent
 * P2002 rolls source and projection back together (brief rule 4). `now` is the caller's
 * frozen instant, never read here.
 */
export async function surfaceNeedsReview(
  orgId: string,
  mail: ParsedMail,
  raw: Buffer,
  relevance: Relevance,
  auth: { dkim: string | null; spf: string | null },
  preArchivedDocumentId: string | null,
  now: Date,
  override?: {
    reasoning?: string;
    entityId?: string;
    /** Connected Gmail provider ids used only to open the exact authenticated
     * thread from review surfaces. */
    gmailConnectionId?: string;
    gmailMessageId?: string;
    gmailThreadId?: string;
    protectUnreadDocument?: boolean;
    protectDocumentEvidence?: boolean;
    protectIncompleteExtraction?: boolean;
  }
): Promise<boolean> {
  const subject = (mail.subject ?? "(no subject)").slice(0, 200);
  const fromAddr = mail.from?.value?.[0]?.address ?? "(unknown sender)";
  // Persist the original email bytes only when the caller did NOT already archive it
  // (best-effort fallback — network op OUTSIDE the tx). When preArchivedDocumentId is set,
  // that Document is reused and NO second upload happens (the provenance-PR reuse path).
  const uploaded = preArchivedDocumentId
    ? null
    : await uploadDocumentBytes(raw, {
        orgId,
        filename: `${subject.replace(/[^\w.-]+/g, "_").slice(0, 80) || "email"}.eml`,
        contentType: "message/rfc822",
      });

  const authNote =
    auth.dkim || auth.spf
      ? ` Auth: dkim=${auth.dkim ?? "?"}, spf=${auth.spf ?? "?"}.`
      : " Auth: unavailable.";
  const reasoning =
    override?.reasoning ??
    `Collected an email (${relevance.tier === 1 ? "known payer" : "payment-signal"}) but no ` +
      `remittance line could be extracted from its body or attachments. From ${fromAddr}, ` +
      `subject "${subject}". Open the original and reconcile by hand.${authNote}`;

  // entityId MUST be a run-STABLE key so the OPEN partial-unique (orgId, entityId,
  // actionType) actually de-dupes re-delivery / at-least-once retry of the SAME email.
  // It is derived from the stable messageId (the RFC822 Message-ID, constant across
  // redeliveries) — NEVER the freshly-minted Document cuid, which changes every run and
  // would defeat both the app-layer read and the DB backstop (findings: entityId=fresh
  // documentId is not idempotent → duplicate cards + orphan .eml Documents on every
  // reprocess). The Document id, when persisted, rides in the payload instead.
  //
  // MERGE NOTE (release ← main): the Message-ID-less fallback keeps the RELEASE
  // branch's `sha256(raw)` identity rather than `sender:subject`, which collapsed
  // two DIFFERENT emails that merely share a sender and a subject into one card.
  // It is wrapped in main's `boundedStableKey` so the bounding/collision property
  // above still holds.
  const sourceIdentity = mail.messageId
    ? `email:${mail.messageId}`
    : `email-sha256:${sha256Hex(raw)}`;
  const entityId = boundedStableKey(override?.entityId ?? sourceIdentity);

  const dedupeKey = inboxDedupeKey.reconNeedsReview(entityId);

  await withOrg(orgId, async (tx) => {
    // Idempotency FIRST: if an OPEN needs-review card already exists for this stable
    // entity, skip entirely — do NOT mint a duplicate Document (createDocumentRow always
    // creates a new R2-backed row) before we know a card is needed. The DB partial-unique
    // is the hard backstop for the check-then-act race; this read avoids common churn.
    const existing = await tx.inboxItem.findFirst({
      where: {
        orgId,
        sourceAgent: RECON_SOURCE_AGENT,
        dedupeKey,
        state: { not: "Resolved" }, // prisma-not-ok: InboxItem.state is NOT NULL
      },
      select: { id: true },
    });
    if (existing) return;

    // Prefer the caller's pre-archived Document (provenance PR reuse); only when the caller
    // had none (best-effort archive failed) do we create a Document from the fallback upload.
    let documentId: string | null = preArchivedDocumentId;
    if (!documentId && uploaded) {
      const doc = await createDocumentRow(tx, {
        orgId,
        key: uploaded.key,
        sha256: uploaded.sha256,
        source: "email",
        kind: "evidence",
        mime: "message/rfc822",
        sizeBytes: uploaded.sizeBytes,
        filename: `${subject.slice(0, 80)}.eml`,
      });
      documentId = doc.id;
    }
    // INTENT-SOURCE flag (finding: the nightly noise sweep re-judges a stored card by
    // from+subject ONLY — it has no attachment visibility). A card whose payment intent
    // came from a remittance-SHAPED attachment (CSV/PDF) that the deterministic adapters
    // could not parse (e.g. a Syngin "TRANSPORT STATUS" carrying a CSV, or a scanned PDF)
    // has an ops-y subject that isStoredCardNoise would wrongly re-classify as noise and
    // EXPIRE — silently destroying the "real-but-unparseable remittance is never lost"
    // guarantee. Persist that the intent was attachment-sourced so expireNoiseCards can
    // skip it (a subject-only re-judgment must not overrule an attachment signal).
    const protectedDocumentEvidence =
      override?.protectUnreadDocument === true || override?.protectDocumentEvidence === true;
    const intentFromAttachment = protectedDocumentEvidence || hasRemittanceShapedAttachment(mail);
    // STRONG-vs-GENERIC attachment signal (finding 3). intentFromAttachment is true for ANY
    // PDF (hasRemittanceShapedAttachment = CSV OR any PDF), which is the right conservative
    // guard for the SUBJECT-ONLY sweep (expireNoiseCards has no attachment visibility). But
    // the RE-FETCH sweep (expireRefetchedNoiseCards) re-reads the whole email and applies the
    // full strong-signal bar — there, blanket-skipping every attachment card is exactly what
    // makes it unable to expire the generic-PDF flood (Syngin assignment ratecons) it targets.
    // Record the NARROWER "strong" attachment signal — a CSV (Cox remittance carrier) or a
    // remit-NAMED PDF (voucher/VENDPYMT/remittance…) — the same shapes hasStrongCardSignal
    // honors. The re-fetch sweep skips ONLY these; a GENERIC PDF card is re-judged (and, if it
    // no longer cards under today's rules, expired). CSV/remit-named cards stay protected.
    const strongAttachmentSignal = hasCsvAttachment(mail) || hasRemitNamedPdf(mail);
    const payload = {
      actionType: RECON_NEEDS_REVIEW_ACTION,
      documentId,
      from: fromAddr,
      subject,
      tier: relevance.tier,
      auth,
      intentFromAttachment,
      strongAttachmentSignal,
      unreadDocument: override?.protectUnreadDocument === true,
      incompleteExtraction: override?.protectIncompleteExtraction === true,
      ...(override?.gmailConnectionId ? { gmailConnectionId: override.gmailConnectionId } : {}),
      ...(override?.gmailMessageId ? { gmailMessageId: override.gmailMessageId } : {}),
      ...(override?.gmailThreadId ? { gmailThreadId: override.gmailThreadId } : {}),
    };
    // R11: the savepoint + P2002-as-"already carded" dance this function taught
    // the codebase now lives INSIDE `upsertInboxItem`. It is not optional here:
    // a concurrent run can win the check-then-act race above and commit the same
    // stable-key card first, and without the savepoint that P2002 aborts the
    // whole `withOrg` transaction (25P02) and propagates as a transient
    // failure, wedging the API delivery on this message. The producer returns
    // `already-carded` instead so the durable delivery can settle normally.
    //
    // `sourceFingerprint` is the stable EMAIL identity, not the payload: a
    // needs-review card has no derived numbers to drift, so re-observing the
    // same email must never bump `version` (contract §1.3).
    await upsertInboxItem(tx, orgId, now, {
      sourceAgent: RECON_SOURCE_AGENT,
      dedupeKey,
      sourceType: RECON_MESSAGE_SOURCE_TYPE,
      sourceId: entityId,
      kind: RECON_NEEDS_REVIEW_ACTION,
      reason: reasoning,
      entityType: RECON_DOCUMENT_ENTITY_TYPE,
      entityId,
      proposedArgs: payload as Prisma.InputJsonValue,
      proposalHash: inboxProposalHash(payload),
      sourceFingerprint: `v1:${entityId}`,
    });
  });
  return true;
}
