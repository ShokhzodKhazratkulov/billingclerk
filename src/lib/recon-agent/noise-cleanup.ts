/**
 * Reconciliation agent — the needs-review NOISE self-cleanup sweeps, lifted out
 * of `./run.ts` to pay for the Phase 2C projection-wiring LOC (run.ts is pinned
 * at the LOC ceiling in `scripts/check-loc.mjs`'s ALLOWLIST). Both sweeps only
 * ever touch `recon_needs_review` cards (entityType Document); the match+propose
 * sweep proper stays in run.ts.
 *
 * SERVER-ONLY: db/with-org. Never import from a client bundle (C-8).
 */
import "server-only";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { isStoredCardNoise } from "@/lib/recon-agent/noise-classify";
import { resolveInboxItemById } from "@/lib/inbox/producers";
import {
  RECON_SOURCE_AGENT,
  RECON_MESSAGE_SOURCE_TYPE,
  RECON_NEEDS_REVIEW_ACTION,
} from "@/lib/recon-agent/constants";

/**
 * R11: both sweeps now read and RESOLVE `InboxItem` rows instead of flipping
 * `AgentAction.status` to `Expired` and dual-writing a projection retire. The
 * decision rule — "re-judge the stored card under TODAY's classifier and remove
 * it only if it no longer cards" — is unchanged, including its conservative
 * arms (never expire on error, never expire an attachment-sourced card).
 *
 * The card's metadata used to live in `AgentAction.payload`, a JSON STRING; on
 * the spine it is `InboxItem.proposedArgs`, real JSONB. `readCardMeta` therefore
 * takes a parsed value and no longer needs a `JSON.parse` inside a try/catch —
 * a malformed payload is now impossible to write rather than something every
 * reader has to survive.
 */

/** Max stored .eml re-fetches per sweep (oldest cards first) so a backlog can't blow the
 *  cron budget with R2 round-trips. */
const REFETCH_CLEANUP_CAP = 50;

/** Read the { from, subject, intentFromAttachment } a needs-review card persisted, or null
 *  (never throws). intentFromAttachment defaults to false for legacy cards written before
 *  the flag existed — they fall through to the subject-only re-judgment as before. */
function readCardMeta(payload: unknown): {
  from?: string | null;
  subject?: string | null;
  tier?: number | null;
  intentFromAttachment: boolean;
  strongAttachmentSignal: boolean;
  incompleteExtraction: boolean;
} | null {
  // A non-object payload has no metadata to read. `null` here means "leave the
  // card alone", which is the conservative arm this whole module is built on.
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return null;
  {
    const obj = payload as {
      from?: unknown;
      subject?: unknown;
      tier?: unknown;
      intentFromAttachment?: unknown;
      strongAttachmentSignal?: unknown;
      incompleteExtraction?: unknown;
    };
    return {
      from: typeof obj.from === "string" ? obj.from : null,
      subject: typeof obj.subject === "string" ? obj.subject : null,
      // tier feeds the subject-only re-judgment: a tier-2 card with no payment word in
      // its subject expires (its body-signal admission parsed to nothing — prod: load
      // offers with prices). Absent/garbled tier → null → the tier rule never fires.
      tier: typeof obj.tier === "number" ? obj.tier : null,
      intentFromAttachment: obj.intentFromAttachment === true,
      // The NARROWER strong-attachment signal (CSV / remit-named PDF) — see the poller.
      // Absent on legacy cards → false → the re-fetch sweep re-judges them via the full
      // email (wouldCardOnReview keeps a genuine CSV/remit-named card on its own).
      strongAttachmentSignal: obj.strongAttachmentSignal === true,
      // A provider-deferred/partial source is not evidence of noise. Preserve
      // the review receipt until an operator inspects the archived original.
      incompleteExtraction: obj.incompleteExtraction === true,
    };
  }
}

/**
 * R2 RE-FETCH self-cleanup (precision-v2). For up to REFETCH_CLEANUP_CAP OPEN needs-review
 * cards (oldest first), re-fetch the stored raw .eml from R2 via payload.documentId and
 * re-run the CURRENT relevance + strong-signal card-bar over the FULL email. A card that no
 * longer cards is expired ('noise-rules-tightened'). On ANY fetch/parse failure the card is
 * LEFT UNTOUCHED (never expire on error). Dynamic imports keep the static graph free of
 * mailparser/storage dependencies and module cycles.
 *
 * Cards whose intent was ATTACHMENT-sourced are skipped (an attachment the adapters can't
 * parse is still a real remittance — the same guard expireNoiseCards applies).
 *
 * PROJECTION DUAL-WRITE (PROJECTION_STRATEGY_BRIEF.md row 14, strategy A / retire) goes
 * INSIDE the SAME per-card `withOrg` as the guarded flip below — never widened to span the
 * loop: there is R2 fetch + MIME parse between one card's read and its write, and batching
 * the retire across cards would mean holding the projection call across that network I/O
 * for every OTHER card in the batch too.
 */
export async function expireRefetchedNoiseCards(orgId: string, now: Date): Promise<number> {
  // Oldest-first, capped — read the candidate cards + their stored documentId.
  const open = await withOrg(orgId, (tx) =>
    tx.inboxItem.findMany({
      where: {
        orgId,
        sourceAgent: RECON_SOURCE_AGENT,
        sourceType: RECON_MESSAGE_SOURCE_TYPE,
        kind: RECON_NEEDS_REVIEW_ACTION,
        state: { not: "Resolved" }, // prisma-not-ok: InboxItem.state is NOT NULL
      },
      orderBy: { createdAt: "asc" },
      take: REFETCH_CLEANUP_CAP,
      select: { id: true, proposedArgs: true },
    })
  );
  if (open.length === 0) return 0;

  // Dynamic imports (no static cycle; heavy deps only loaded when there is work).
  const [{ wouldCardOnReview, buildAllowlist }, { getDocumentUrl }, { simpleParser }] = await Promise.all([
    import("@/lib/recon-agent/gmail-message-intake"),
    import("@/lib/storage"),
    import("mailparser"),
  ]);
  const allowlist = buildAllowlist();

  let expired = 0;
  for (const card of open) {
    const meta = readCardMeta(card.proposedArgs);
    if (meta == null) continue; // unreadable payload → leave it (conservative)
    // Skip ONLY cards whose intent came from a STRONG attachment signal (CSV / remit-named
    // PDF — finding 3). A GENERIC-PDF card (Syngin assignment ratecons — the flood this sweep
    // exists to clean) is NOT skipped: it is re-fetched + re-judged below, and if it no longer
    // cards under today's tightened rules it is expired. wouldCardOnReview re-detects a real
    // CSV/remit-named attachment from the full email, so a genuine remittance-shaped card is
    // kept even when strongAttachmentSignal is absent (legacy card written before this flag).
    if (meta.strongAttachmentSignal || meta.incompleteExtraction) continue;
    // The stored Document id (the raw .eml pointer). Absent → we can't re-fetch → leave it.
    const args = card.proposedArgs as { documentId?: unknown } | null;
    const documentId =
      args !== null && typeof args === "object" && typeof args.documentId === "string"
        ? args.documentId
        : null;
    if (!documentId) continue;

    // Resolve the Document row (org-checked) → its R2 key → a readable URL → bytes. ANY
    // failure in this chain LEAVES THE CARD (never expire on error).
    try {
      const doc = await withOrg(orgId, (tx) =>
        tx.document.findFirst({ where: { orgId, id: documentId! }, select: { key: true } })
      );
      if (!doc?.key) continue;
      const url = await getDocumentUrl(doc.key, 120);
      const res = await fetch(url);
      if (!res.ok) continue;
      const raw = Buffer.from(await res.arrayBuffer());
      const mail = await simpleParser(raw);
      if (wouldCardOnReview(mail, allowlist)) continue; // still cards → keep it
      // No longer cards under today's rules → RESOLVE it. Guarded, with a
      // fail-closed critical audit, in its own short transaction (the network
      // I/O above may not be held inside one).
      const won = await withOrg(orgId, (tx) =>
        resolveInboxItemById(tx, orgId, now, {
          itemId: card.id,
          sourceAgent: RECON_SOURCE_AGENT,
          outcomeCode: "noise_rules_tightened",
        })
      );
      if (won) expired += 1;
    } catch (e) {
      // Fetch/parse/DB error → LEAVE the card (never expire on error); isolate + continue.
      captureError(e, { scope: "recon-agent.run.refetchCard", extra: { orgId, cardId: card.id } });
      continue;
    }
  }
  return expired;
}

/**
 * NOISE SELF-CLEANUP (PR #223) — expire every OPEN needs-review card whose stored
 * from/subject now re-classifies as noise under the intent gate (isStoredCardNoise).
 *
 * These cards are the Gmail poller's zero-yield surface (actionType recon_needs_review,
 * entityType "Document"); their payload persists `from` + `subject`. The first live sweep
 * carded ~58, most pure ops/marketing noise from KNOWN payer domains — cards that the new
 * intent gate would never have created. Rather than make the owner dismiss ~50 by hand,
 * the nightly cron re-judges each open card's metadata and expires the noise. Per-card
 * guarded updateMany (verify-agent parity); a card whose payload won't parse is LEFT ALONE
 * (conservative — never expire a card we can't read). Purely additive: it expires only,
 * never creates, so re-running is idempotent (an already-Expired card is out of scope).
 *
 * PROJECTION DUAL-WRITE (PROJECTION_STRATEGY_BRIEF.md row 15, strategy A / retire over the
 * SET of ids the guarded flips actually won) — no network I/O in this tx, so the retire
 * call is ONE batched call after the loop, still inside the same `withOrg` as every flip
 * (verify-agent `expireStaleCards` parity).
 */
export async function expireNoiseCards(orgId: string, now: Date): Promise<number> {
  return withOrg(orgId, async (tx) => {
    const open = await tx.inboxItem.findMany({
      where: {
        orgId,
        sourceAgent: RECON_SOURCE_AGENT,
        sourceType: RECON_MESSAGE_SOURCE_TYPE,
        kind: RECON_NEEDS_REVIEW_ACTION,
        state: { not: "Resolved" }, // prisma-not-ok: InboxItem.state is NOT NULL
      },
      select: { id: true, proposedArgs: true },
    });

    const flippedIds: string[] = [];
    for (const card of open) {
      const meta = readCardMeta(card.proposedArgs);
      if (meta == null) continue; // unparseable payload → leave it (conservative)
      // ATTACHMENT-INTENT GUARD (finding): a card whose payment intent came from a
      // remittance-SHAPED attachment (CSV/PDF the adapters couldn't parse) carries an
      // ops-y subject the poller DELIBERATELY carded (attachment = intent, subject-
      // independent). isStoredCardNoise re-judges from+subject ONLY (no attachment
      // visibility) and would wrongly expire it — destroying the "real-but-unparseable
      // remittance is never lost" guarantee. Never expire an attachment-sourced card.
      if (meta.intentFromAttachment || meta.incompleteExtraction) continue;
      if (!isStoredCardNoise(meta)) continue; // still worth review → untouched
      const won = await resolveInboxItemById(tx, orgId, now, {
        itemId: card.id,
        sourceAgent: RECON_SOURCE_AGENT,
        outcomeCode: "reclassified_noise",
      });
      if (won) flippedIds.push(card.id);
    }

    return flippedIds.length;
  });
}
