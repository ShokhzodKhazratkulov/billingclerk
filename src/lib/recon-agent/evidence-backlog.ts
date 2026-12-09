/**
 * Reconciliation agent — R12 unparsed-format ADAPTER BACKLOG: the zero-yield
 * `recon_needs_review` cards (a collected email the adapters + LLM fallback extracted
 * NOTHING from), grouped by sending domain. This IS the fleet-of-adapters backlog: a
 * repeated domain here is a real payer whose remittance format has no adapter yet.
 *
 * WHY NOT GmailReconIngestion (the R12 brief's original ask): that table (verified
 * against schema.prisma) stores only Gmail provider identifiers (messageId/threadId/
 * historyId) and a lifecycle status — it has NO sender/subject/domain column, so it
 * cannot be grouped by domain without re-fetching each message from Gmail (out of scope,
 * no schema change permitted). `recon_needs_review` cards are the semantically-closest
 * REAL data: they are exactly "zero-yield" (collected, passed the relevance gate, but
 * extracted nothing) and DO carry `from` in their payload (Gmail intake stamps it).
 * GmailReconIngestion's daily VOLUME is covered instead by evidence-intake-stats.ts.
 *
 * ADVERSARIAL-REVIEW FIX (finding 1, HIGH): the first cut counted ONLY status="Proposed"
 * (still-open) cards. A live measurement found 167 cards that AUTO-EXPIRED
 * (RECON_STATUS_EXPIRED, decidedBy NULL — the nightly sweep aged them out, no human ever
 * looked) whose domains were the SAME payers the audit's $23,700 finding named. An
 * expired-unreviewed card is still an exception — it is now counted SEPARATELY per
 * domain (`expiredCount`) so "still open" and "aged out unseen" are never conflated into
 * one number that could be read as "handled".
 *
 * SERVER-ONLY (C-8).
 */
import "server-only";
import { withOrg } from "@/lib/with-org";
import {
  RECON_SOURCE_AGENT,
  RECON_NEEDS_REVIEW_ACTION,
} from "@/lib/recon-agent/constants";
import { reviewExceptionVisibilityWhere } from "@/lib/recon-agent/evidence-visibility";

export interface EvidenceBacklogGroup {
  /** Lowercased sending domain (e.g. "acertusdelivers.com"), or "(unknown)" when a card's
   *  payload carries no `from` (the recon-bridge.ts GmailMessage-entity exhausted path). */
  domain: string;
  /** Still-open (status="Proposed") needs-review cards from this domain. */
  openCount: number;
  /** Auto-expired (status="Expired", decidedBy NULL) — aged out of the sweep window
   *  WITHOUT a human ever deciding on them. See the module header. */
  expiredCount: number;
  /** openCount + expiredCount — the sort key (most total zero-yield mail first). */
  count: number;
  oldestReceivedAt: string; // ISO
  /** One representative subject line for the group, for a human scanning the panel. */
  sampleSubject: string | null;
}

/** Bounded well above measured live volume (223 needs-review cards org-wide, 2026-08-18) —
 *  see evidence-queue.ts's UNIFIED_FETCH_CAP header for the same reasoning. */
const BACKLOG_FETCH_CAP = 5000;

/** Exported for the unit test. */
export function domainOf(from: string | null): string {
  if (!from) return "(unknown)";
  const at = from.lastIndexOf("@");
  if (at < 0) return "(unknown)";
  const domain = from.slice(at + 1).trim().toLowerCase();
  return domain || "(unknown)";
}

/**
 * Open OR auto-expired `recon_needs_review` cards for the org, grouped by sender domain,
 * sorted by total count DESC (the domain generating the most zero-yield mail first — the
 * adapter that would pay off fastest to build). Both an open and an expired card from the
 * same domain land in ONE group with separate counts.
 */
export async function getUnparsedBacklog(orgId: string): Promise<EvidenceBacklogGroup[]> {
  return withOrg(orgId, async (tx) => {
    // R11: both buckets read off `InboxItem.state` — "open" is every non-terminal
    // state, "expired" is the auto-closed `Resolved` one. There is no producer
    // status vocabulary left to keep this list in sync with.
    const rows = await tx.inboxItem.findMany({
      where: {
        orgId,
        sourceAgent: RECON_SOURCE_AGENT,
        kind: RECON_NEEDS_REVIEW_ACTION,
        ...reviewExceptionVisibilityWhere,
      },
      select: { proposedArgs: true, createdAt: true, state: true },
      take: BACKLOG_FETCH_CAP,
    });

    const groups = new Map<
      string,
      { openCount: number; expiredCount: number; oldest: Date; sampleSubject: string | null }
    >();
    for (const row of rows) {
      let from: string | null = null;
      let subject: string | null = null;
      const p = row.proposedArgs;
      if (p !== null && typeof p === "object" && !Array.isArray(p)) {
        const obj = p as { from?: unknown; subject?: unknown };
        from = typeof obj.from === "string" ? obj.from : null;
        subject = typeof obj.subject === "string" ? obj.subject : null;
      }
      const domain = domainOf(from);
      const existing = groups.get(domain) ?? {
        openCount: 0,
        expiredCount: 0,
        oldest: row.createdAt,
        sampleSubject: null,
      };
      if (row.state === "Resolved") existing.expiredCount += 1;
      else existing.openCount += 1;
      if (row.createdAt < existing.oldest) existing.oldest = row.createdAt;
      if (!existing.sampleSubject && subject) existing.sampleSubject = subject;
      groups.set(domain, existing);
    }

    return [...groups.entries()]
      .map(([domain, v]) => ({
        domain,
        openCount: v.openCount,
        expiredCount: v.expiredCount,
        count: v.openCount + v.expiredCount,
        oldestReceivedAt: v.oldest.toISOString(),
        sampleSubject: v.sampleSubject,
      }))
      .sort((a, b) => b.count - a.count);
  });
}
