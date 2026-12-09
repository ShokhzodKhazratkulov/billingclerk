/**
 * Noise-sender management — /api/recon-agent/noise (precision-v2, R12 extends read+remove)
 *
 * POST — "Mark sender as noise". OWNER/ADMIN only (requireRole). Two effects in ONE tx:
 *   (a) append the (normalized) sender to the org's reconNoiseSenders list (dedupe) — the
 *       Gmail poller + nightly sweep then skip that sender BEFORE carding (the raw email is
 *       still archived);
 *   (b) dismiss ALL currently-OPEN recon_needs_review cards from that sender (payload.from
 *       matches) so the inbox clears immediately.
 * Both are audited (one summary row: the sender + how many cards were dismissed).
 *
 * The config write is its own short withOrg tx (org-config.ts opens one); the card sweep is
 * a second withOrg tx. They are ordered append-then-sweep so a sweep failure never leaves the
 * list unwritten (the sender is suppressed going forward even if the immediate cleanup fails).
 *
 * GET (R12) — list the org's current noise senders. Until now there was a write path and NO
 * read path: a sender added here was invisible to every human surface — a permanent, silent
 * suppression with no way to audit or undo it short of a manual DB edit (the R12 brief's
 * "one-way suppression, permanent money hole"). ADMIN ONLY, same tier as the write.
 *
 * DELETE (R12) — remove a sender from the list (body { sender }). The undo half of POST's
 * (a); does NOT restore any cards POST's (b) dismissed (those were real decisions on real
 * cards, not reversed by a config change) — only lets FUTURE mail from that sender resume
 * carding. OWNER/ADMIN only, audited.
 *
 * Thin route: auth → parse/normalize → lib call → audit (write paths) → return.
 */
import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { logAction } from "@/lib/audit";
import { parseOr400, reconNoiseSenderSchema } from "@/lib/validation";
import {
  addReconNoiseSenders,
  removeReconNoiseSenders,
  getReconNoiseSenders,
  normalizeNoiseSender,
  isNoiseSender,
} from "@/lib/recon-agent/config";
import {
  RECON_SOURCE_AGENT,
  RECON_NEEDS_REVIEW_ACTION,
} from "@/lib/recon-agent/constants";

export const runtime = "nodejs";

/**
 * How long a noise-marked card stays suppressed. TEN YEARS, and the number is
 * chosen rather than defaulted: `suppressedUntil` is NOT NULL-able as "forever"
 * on this spine — a snooze always has an expiry so nothing can be hidden
 * permanently by accident (contract §1.2). A decade is the honest way to say
 * "effectively never" while still leaving an auditable date on the row, and it
 * is far beyond the retention horizon of the evidence these cards point at.
 */
const NOISE_SUPPRESSION_UNTIL = (now: Date): Date =>
  new Date(now.getTime() + 10 * 365 * 24 * 60 * 60 * 1000);

export async function GET() {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org;

  try {
    const senders = await getReconNoiseSenders(org.orgId);
    return NextResponse.json({ senders });
  } catch (e) {
    captureError(e, { scope: "api.recon-agent.noise.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to fetch the noise-sender list" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org;

  const body = parseOr400(reconNoiseSenderSchema, await request.json().catch(() => ({})));
  if (body instanceof NextResponse) return body;

  const normalized = normalizeNoiseSender(body.sender);
  if (!normalized) {
    return NextResponse.json(
      { error: "Sender must be an email address or a @domain." },
      { status: 400 }
    );
  }

  try {
    // removeReconNoiseSenders opens its own short withOrg tx (org-config.ts's pattern —
    // same as addReconNoiseSenders above). The audit write gets its own tx too, same
    // ordering rationale as POST: the list write is the state that matters, and an
    // audit-log failure must never roll it back.
    await removeReconNoiseSenders(org.orgId, [normalized]);
    await withOrg(org.orgId, (tx) =>
      logAction(
        org,
        {
          action: "recon_agent.sender_noise_removed",
          entityType: "AgentAction",
          changes: { after: { sender: normalized } },
          route: "DELETE /api/recon-agent/noise",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      )
    );
    return NextResponse.json({ ok: true, sender: normalized });
  } catch (e) {
    captureError(e, { scope: "api.recon-agent.noise.DELETE", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to remove the noise sender" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org;

  const body = parseOr400(reconNoiseSenderSchema, await request.json().catch(() => ({})));
  if (body instanceof NextResponse) return body;

  // Normalize + reject garbage (a bare word with no "@" is not a valid sender/domain).
  const normalized = normalizeNoiseSender(body.sender);
  if (!normalized) {
    return NextResponse.json(
      { error: "Sender must be an email address or a @domain." },
      { status: 400 }
    );
  }

  try {
    // (a) Append to the org's noise list (its own short withOrg tx via org-config).
    await addReconNoiseSenders(org.orgId, [normalized]);

    // (b) Dismiss every OPEN needs-review card whose payload.from matches this sender.
    const now = new Date();
    const dismissed = await withOrg(org.orgId, async (tx) => {
      const open = await tx.inboxItem.findMany({
        where: {
          orgId: org.orgId,
          sourceAgent: RECON_SOURCE_AGENT,
          kind: RECON_NEEDS_REVIEW_ACTION,
          state: { not: "Resolved" }, // prisma-not-ok: InboxItem.state is NOT NULL
        },
        select: { id: true, proposedArgs: true },
        // Sender-scoped sweep; bound guards the per-id loop's tx duration below.
        take: 500,
      });
      const matchIds: string[] = [];
      for (const card of open) {
        const p = card.proposedArgs;
        const from =
          p !== null && typeof p === "object" && !Array.isArray(p) &&
          typeof (p as { from?: unknown }).from === "string"
            ? ((p as { from: string }).from)
            : null;
        if (from && isNoiseSender(from, [normalized])) matchIds.push(card.id);
      }
      // R11 — THE HUMAN'S MARK-AS-NOISE IS A SUPPRESSION, NOT A DELETE.
      //
      // Contract §1.2: "Dismissal IS a snooze with a reason and an expiry. There
      // is no delete." And a `Suppressed` item KEEPS its dedupe slot, which is
      // exactly what this operation needs: the whole point of marking a sender
      // as noise is that the next poll must not re-create the card it just hid.
      // Resolving these instead would RELEASE the slot and let the very next
      // intake cycle re-mint every one of them — the 68/88 hiding failure
      // returning inverted, which is the failure §1.2 was written about.
      //
      // The suppression window is deliberately long rather than infinite: the
      // sender is on the org's noise list now, so the classifier stops carding
      // it at intake; this is the belt on the card that already exists.
      //
      // Per-id guarded `updateMany` (not one batch statement) so the count that
      // is REPORTED is the count this call actually won — a batch statement
      // returns a total that silently includes rows a concurrent decision took.
      const flippedIds: string[] = [];
      for (const id of matchIds) {
        const res = await tx.inboxItem.updateMany({
          where: { orgId: org.orgId, id, state: { not: "Resolved" } }, // prisma-not-ok: NOT NULL
          data: {
            state: "Suppressed",
            suppressedUntil: NOISE_SUPPRESSION_UNTIL(now),
            suppressReason: `sender ${normalized} marked as noise`,
          },
        });
        if (res.count > 0) flippedIds.push(id);
      }
      const count = flippedIds.length;
      await logAction(
        org,
        {
          action: "recon_agent.sender_marked_noise",
          entityType: "AgentAction",
          changes: { after: { sender: normalized, dismissed: count } },
          route: "POST /api/recon-agent/noise",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return count;
    });

    return NextResponse.json({ ok: true, sender: normalized, dismissed });
  } catch (e) {
    captureError(e, { scope: "api.recon-agent.noise", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to mark sender as noise" }, { status: 500 });
  }
}
