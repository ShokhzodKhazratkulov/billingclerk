/**
 * Daily AR billing cron. Replaces the Python agent's run_billing_cycle +
 * in-process scheduler. Triggered externally by cron-job.org. Buckets
 * delivered+unpaid loads by days-to-due, emails one
 * internal AR digest (the schema has no broker email yet), and posts a Telegram
 * summary to the dispatcher.
 *
 * Auth: Authorization: Bearer CRON_JOB_KEY.
 */
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { formatUSD, invoiceFaceValueCents } from "@/lib/money";
import { emailDeliveryReadiness, sendEmail } from "@/lib/email";
import { dailyDigest, overdueRows } from "@/lib/telegram/reports";
import { captureError } from "@/lib/observe";
import { monitorCron } from "@/lib/cron-monitor";
import { isCronJobRequestAuthorized } from "@/lib/cron-auth";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { withOrg } from "@/lib/with-org";
import { dayNumberUTC, startOfDayUTC } from "@/lib/date-utils";
import { bucketFor, deriveOverdueUpdate, deriveOverdueDemoteUpdate } from "@/lib/billing-cron";
import { isDigestEnabled } from "@/lib/telegram/settings";
import { logAction, systemActor } from "@/lib/audit";
import { captureAndPersistArSnapshot } from "@/lib/ar-snapshot";
import { runArAgentForOrg } from "@/lib/ar-agent/run";
import { claimArAgentRun } from "@/lib/ar-agent/cron-claim";
import {
  inboxDigestSummaryLine,
  readInboxDigestSummary,
} from "@/lib/telegram/agent-digest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Adversarial fix 3 (mirrors sync-qbo route.ts:36): this route fans out over every
// org doing sequential DB txns + email/Telegram sends, and the AR-agent stage adds
// per-proposal work on the tail — at the platform's default (~60s) function
// timeout a slow morning kills LATER orgs' Overdue promotion/digest for the day,
// and their burned NotificationLog claims block a same-day retry (known
// limitation of the claim-first idempotency model: no-duplicate beats
// at-least-once for the operator digest/push; a lost day self-heals tomorrow).
// 300s gives the whole fan-out real headroom.
export const maxDuration = 300;

function hasErrorFlag(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    "error" in value &&
    value.error === true
  );
}

type OrgBillingResult = {
  orgId: string;
  green: number;
  yellow: number;
  red: number;
  flagged: number;
  emailed: boolean;
  pushed: boolean;
  deliveryAttempted: number;
  deliveryFailed: number;
  skipped?: boolean;
  error?: boolean;
  overdueDerived?: number;
  overdueDemoted?: number;
  arAgent?: unknown;
};

// Day-granular comparison (compare DATES, not instants) now lives in the shared
// date-utils so the AR cron, the days-remaining chip, and reports all use ONE
// authority — see the import above.

export async function GET(request: NextRequest) {
  if (!isCronJobRequestAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  return monitorCron("billing", async () => {
    // Fan out over every tenant: each org gets its own AR digest + Telegram push.
    // (Was hardcoded to org_default, so a second org's overdue invoices were
    // silently never chased — the multi-tenant billing gap.)
    const orgs = await prisma.organization.findMany({ select: { id: true } });
    const perOrg: OrgBillingResult[] = [];
    for (const { id: CRON_ORG_ID } of orgs) {
      // Per-org isolation: one tenant's failure must not abort the fan-out for
      // every org after it (their digests would silently never send that day).
      // The failed org's idempotency claim stays burned — sends may have
      // partially completed before the throw, and no-duplicate beats
      // at-least-once for the digest/push; it self-heals next day.
      try {
        perOrg.push(await runOrgBilling(CRON_ORG_ID));
      } catch (e) {
        captureError(e, { scope: "cron.billing.org", extra: { orgId: CRON_ORG_ID } });
        perOrg.push({ orgId: CRON_ORG_ID, green: 0, yellow: 0, red: 0, flagged: 0, emailed: false, pushed: false, deliveryAttempted: 0, deliveryFailed: 0, error: true });
      }
    }
    const orgErrors = perOrg.filter(
      (result) => result.error === true || hasErrorFlag(result.arAgent)
    ).length;
    const deliveryAttempted = perOrg.reduce(
      (total, result) => total + result.deliveryAttempted,
      0
    );
    const deliveryFailed = perOrg.reduce(
      (total, result) => total + result.deliveryFailed,
      0
    );
    return {
      result: NextResponse.json({
        orgs: perOrg.length,
        results: perOrg,
        deliveries: { attempted: deliveryAttempted, failed: deliveryFailed },
      }),
      failed: orgErrors > 0 || deliveryFailed > 0,
      summary: {
        orgs: perOrg.length,
        orgErrors,
        skipped: perOrg.filter((result) => result.skipped === true).length,
        flagged: perOrg.reduce((total, result) => total + result.flagged, 0),
        deliveryAttempted,
        deliveryFailed,
      },
    };
  });
}

/** Run the AR digest + Telegram push for a single org. */
async function runOrgBilling(
  CRON_ORG_ID: string
): Promise<OrgBillingResult> {
  // Idempotency claim FIRST (claim-then-send): insert this org's UTC-day key
  // into NotificationLog before any email/Telegram goes out. A double-fired
  // cron (scheduler overlap, manual retrigger, cron-job.org retry) hits the
  // (orgId, kind, dedupeKey) UNIQUE on its second claim and skips the whole
  // org — the operator can never receive a duplicate digest/push. Tradeoff:
  // a crash after claim but before send loses that day's digest (next day
  // self-heals); no-duplicate beats at-least-once for a daily summary.
  // ONE frozen `now` for the whole org iteration (sync-qbo convention,
  // route.ts:74-76): the overdue-derive boundary, the digest bucketing, and the
  // AR snapshot's asOf all read the same instant, so they can never disagree
  // mid-iteration.
  const now = new Date();
  const todayKey = now.toISOString().slice(0, 10); // UTC day
  try {
    await withOrg(CRON_ORG_ID, (tx) =>
      tx.notificationLog.create({
        data: { orgId: CRON_ORG_ID, kind: "billing-cron", dedupeKey: todayKey },
      })
    );
  } catch (e) {
    if (isUniqueViolation(e)) {
      return { orgId: CRON_ORG_ID, green: 0, yellow: 0, red: 0, flagged: 0, emailed: false, pushed: false, deliveryAttempted: 0, deliveryFailed: 0, skipped: true };
    }
    throw e;
  }

  // Phase C — invoiceStatus "Overdue" date-sync (server truth, C-2 fix). BEFORE
  // the digest/report reads below, so the same run's Telegram digest sees the
  // fresh statuses. TWO set-based writes over the cron-owned value:
  //  - PROMOTE: billed (Invoiced|Sent) + unpaid + 1+ calendar day past due
  //    → "Overdue" (deriveOverdueUpdate);
  //  - DEMOTE: "Overdue" + unpaid + no-longer-past-due (dueDate null or moved to
  //    today/future — e.g. Telegram "Snooze 7d" or a manual dueDate edit, which
  //    write dueDate ONLY) → "Sent" (deriveOverdueDemoteUpdate). Without this a
  //    snoozed row would be stranded as Overdue forever: nothing else writes it
  //    off that value except payment (→ Paid) or a manual status edit.
  // The two where-clauses are DISJOINT on invoiceStatus ({Invoiced,Sent} vs
  // "Overdue"), so no row can match both in one run — the writes can't fight.
  // Never touches Pending/Paid in either direction; idempotent (converged rows
  // don't re-match). Audited ONCE per org per run, only when either write changed
  // rows, with { promoted, demoted } detail and the system "cron" actor — mirrors
  // the retention cron's audit idiom.
  const startOfToday = startOfDayUTC(now);
  const overduePromote = deriveOverdueUpdate(CRON_ORG_ID, startOfToday);
  const overdueDemote = deriveOverdueDemoteUpdate(CRON_ORG_ID, startOfToday);
  const { promoted: overdueDerived, demoted: overdueDemoted } = await withOrg(
    CRON_ORG_ID,
    async (tx) => {
      const promoteRes = await tx.financials.updateMany(overduePromote);
      const demoteRes = await tx.financials.updateMany(overdueDemote);
      if (promoteRes.count > 0 || demoteRes.count > 0) {
        await logAction(
          systemActor(CRON_ORG_ID, "cron"),
          {
            action: "billing.overdue_derived",
            entityType: "Organization",
            entityId: CRON_ORG_ID,
            changes: { after: { promoted: promoteRes.count, demoted: demoteRes.count } },
            route: "GET /api/cron/billing",
          },
          tx
        );
      }
      return { promoted: promoteRes.count, demoted: demoteRes.count };
    }
  );

  // Phase C — monthly AR aging snapshot (point-in-time). Own idempotent gate
  // (first few UTC days of a month + no existing row for the closing month), own
  // withOrg tx inside. Never throws (fail-soft): a snapshot failure must not abort
  // this org's AR digest. Reuses the dashboard's arAging() verbatim so the
  // stored buckets can never diverge from the live number.
  try {
    await captureAndPersistArSnapshot(CRON_ORG_ID, now);
  } catch (e) {
    captureError(e, { scope: "cron.billing.arSnapshot", extra: { orgId: CRON_ORG_ID } });
  }

  // Load + Financials are RLS-governed; read this org's loads inside its withOrg
  // tx. (The Organization enumeration in GET is outside scope — non-governed.)
  const loads = await withOrg(CRON_ORG_ID, (tx) =>
    tx.load.findMany({
      // OWNER RULE (locked): EXCLUDE COD loads from the AR digest — a
      // cash-at-delivery load is never dunned. Positive predicate (C-1:
      // paymentMethod NOT NULL, "BILL" default).
      where: { orgId: CRON_ORG_ID, status: "Delivered", paymentMethod: "BILL", financials: { invoiceStatus: { not: "Paid" } } }, // prisma-not-ok: invoiceStatus NOT NULL (schema @default Pending) — no NULL row to drop
      // Financials only. The broker's email/emailSource was pulled here solely to
      // feed the deleted legacy dunning loop (§23 Decision 3, lever 2); nothing in
      // this cron emails a customer any more, so the join is gone with it.
      include: { financials: true },
    })
  );

  let green = 0,
    yellow = 0,
    red = 0;
  const actionLines: string[] = [];
  const todayDay = dayNumberUTC(now);

  for (const load of loads) {
    const fin = load.financials;
    if (!fin) continue;
    const broker = load.customerName;
    const rate = formatUSD(invoiceFaceValueCents(fin.grossRate, fin.invoiceAccessorialCents));

    // Prefer canonical Financials.dueDate; fall back to the legacy Load.dates JSON.
    let dueDay: number | null = null;
    if (fin.dueDate) {
      dueDay = dayNumberUTC(new Date(fin.dueDate));
    } else if (load.dates) {
      try {
        const due = JSON.parse(load.dates)?.due;
        if (due) {
          const parsed = new Date(`${due}T00:00:00Z`);
          if (!isNaN(parsed.getTime())) dueDay = dayNumberUTC(parsed);
        }
      } catch {
        /* ignore malformed legacy JSON */
      }
    }
    if (dueDay === null) continue;

    // Bucket decision comes from the tested, pure classifyDaysLeft (via
    // bucketFor) — NOT an inline ternary chain — so an off-by-one here fails
    // a unit test instead of shipping straight to the daily operator digest.
    // See src/lib/billing-cron.ts.
    const { daysLeft, bucket } = bucketFor(dueDay, todayDay);
    if (bucket === "red") {
      if (daysLeft < 0) {
        actionLines.push(`🔴 PAST DUE ${Math.abs(daysLeft)}d — ${broker}: load ${load.id} (${rate})`);
      } else {
        actionLines.push(`🔴 DUE TODAY — ${broker}: load ${load.id} (${rate})`);
      }
      red++;
    } else if (bucket === "yellow") {
      actionLines.push(`🟡 due in ${daysLeft}d — ${broker}: load ${load.id} (${rate})`);
      yellow++;
    } else {
      green++;
    }
  }

  let deliveryAttempted = 0;
  let deliveryFailed = 0;
  const attemptEmail = async (
    to: string,
    subject: string,
    body: string
  ): Promise<boolean> => {
    const readiness = emailDeliveryReadiness(CRON_ORG_ID);
    if (!readiness.ready && readiness.code === "EMAIL_DISABLED_FOR_ORG") return false;
    deliveryAttempted++;
    try {
      const { ok } = await sendEmail(to, subject, body, { orgId: CRON_ORG_ID });
      if (!ok) deliveryFailed++;
      return ok;
    } catch (error) {
      deliveryFailed++;
      captureError(error, { scope: "cron.billing.email" });
      return false;
    }
  };

  // One internal AR digest to the operator.
  const notify = process.env.BILLING_NOTIFY_EMAIL;
  let emailed = false;
  if (actionLines.length && notify) {
    emailed = await attemptEmail(
      notify,
      `Payment follow-up: ${actionLines.length} load${actionLines.length === 1 ? "" : "s"}`,
      "These delivered loads have unpaid balances that need follow-up:\n\n" +
        actionLines.join("\n")
    );
  }

  // NO customer-facing send lives in this cron. The legacy per-broker "Past-due
  // invoice reminder" loop that used to sit here — gated only by the opt-in
  // `dunning_emails:<orgId>` AppConfig toggle — was DELETED 2026-08-04 under §23
  // Decision 3, lever 2 ("delete outright", signed). It was a second, weaker
  // broker-email path outside the AR agent: no ladder, no per-day cap, no send
  // cooldown, and its own ad-hoc trust check. Broker dunning now has exactly ONE
  // path — the AR agent (own kill switch, draft-only, auto-send ceiling 0).
  // Everything in this function is operator-facing: the Overdue promote/demote,
  // the AR snapshot, the internal digest to BILLING_NOTIFY_EMAIL, and the
  // Telegram push below. Do not add a customer recipient to attemptEmail here.

  // Telegram push to the dispatcher: the rich "what needs you today" digest
  // (overdue + unbilled + stuck), then one actionable card per overdue invoice
  // (Remind / Mark paid / Snooze) so the morning push is tappable, not just
  // informational. Falls back silently if Telegram isn't configured.
  const chatId = process.env.DISPATCHER_CHAT_ID;
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  let pushed = false;
  // /settings digest toggle (T1): an org that turned the morning push off
  // still gets its AR digest email — only the Telegram push is skipped.
  if (chatId && botToken && (await isDigestEnabled(CRON_ORG_ID))) {
    // No blanket parse_mode: the overdue cards are plain text with dynamic
    // customer names — a formatting character in a name under a parse_mode
    // makes Telegram 400 the whole message. The digest opts into HTML itself.
    // One retry honoring Telegram's 429 retry_after (we send up to 11 messages
    // back-to-back; capped at 10s so a hostile hint can't stall the cron).
    const send = async (body: Record<string, unknown>): Promise<void> => {
      deliveryAttempted++;
      try {
        const post = () =>
          fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ chat_id: chatId, ...body }),
          });
        const first = await post();
        if (first.status !== 429) {
          if (!first.ok) {
            throw new Error(`Telegram send failed with status ${first.status}`);
          }
          return;
        }
        const retryAfterSec = Number((await first.json().catch(() => null))?.parameters?.retry_after ?? 1);
        await new Promise((r) => setTimeout(r, Math.min(retryAfterSec, 10) * 1000));
        const retry = await post();
        if (!retry.ok) {
          throw new Error(`Telegram retry failed with status ${retry.status}`);
        }
      } catch (error) {
        deliveryFailed++;
        throw error;
      }
    };
    try {
      // Fetch the governed report data inside ONE withOrg tx (dailyDigest +
      // overdueRows + the AR-agent pending-proposals summary all read RLS-
      // governed tables), THEN do the network sends OUTSIDE the tx — a withOrg
      // tx must never stay open across a fetch().
      //
      // Ordering note: this reads whatever is STILL Proposed from PRIOR runs —
      // the AR-agent stage itself runs AFTER this push (see the Phase D comment
      // below, an intentional Stage 3 ordering so the agent reasons over the
      // freshly-derived Overdue statuses). Today's brand-new proposals surface
      // in the Inbox immediately and in TOMORROW's digest; this is the live
      // "awaiting a decision" backlog, which is the more honest number anyway
      // (a proposal from 3 days ago that's still pending should keep showing
      // until decided/expired, not just on the day it was created).
      const { digestText, overdue, inboxSummary } = await withOrg(CRON_ORG_ID, async (tx) => ({
        digestText: await dailyDigest(CRON_ORG_ID, tx),
        overdue: await overdueRows(CRON_ORG_ID, tx),
        inboxSummary: await readInboxDigestSummary(tx, CRON_ORG_ID),
      }));
      const digestWithAgent = digestText + inboxDigestSummaryLine(inboxSummary);
      await send({ text: digestWithAgent, parse_mode: "HTML" });
      for (const r of overdue.slice(0, 10)) {
        await send({
          text: `🔴 ${r.daysLate}d late — ${r.customerName}: load ${r.loadRef} (${formatUSD(r.grossRate)})`,
          reply_markup: {
            inline_keyboard: [
              [
                { text: "📧 Remind", callback_data: `remind:${r.loadId}` },
                { text: "✅ Mark paid", callback_data: `paid:${r.loadId}` },
                { text: "😴 Snooze 7d", callback_data: `snooze:${r.loadId}` },
              ],
            ],
          },
        });
      }
      // R11 REMOVED the five tappable Approve / Dismiss proposal cards. See
      // `src/lib/telegram/agent-digest.ts`'s header: the decide engine they
      // called is deleted, and repointing them at the inbox executor would have
      // meant mapping a Telegram chat id to "may approve a $4,200 booking"
      // (DEFECT_LOG C-6). The digest still REPORTS the waiting decisions and
      // their dollar total, one line above; it no longer offers to make them.
      pushed = true;
    } catch (e) {
      captureError(e, { scope: "cron.billing.push" });
    }
  }

  // Phase D — AR collections AGENT stage. Runs AFTER the Overdue promote/demote +
  // ArSnapshot + digest above so it reasons over the fresh statuses. FAIL-OPEN
  // relative to the rest of the cron: an ar-agent throw must NEVER break Overdue
  // promotion or the digest that already ran — it's a best-effort tail step
  // (try/catch + captureError, like the ArSnapshot step). Own per-org per-UTC-day
  // idempotency claim (NotificationLog kind="ar-agent-cron", the same pattern the
  // whole-cron claim uses) so a double-fired cron doesn't run the stage twice; the
  // proposer is ALSO idempotent internally (per-financialsId per-day), so this is a
  // cheap outer guard, not the sole one. The kill switch (config.enabled) is checked
  // INSIDE runArAgentForOrg (and again at the executor) independent of this claim.
  let arAgent: Awaited<ReturnType<typeof runArAgentForOrg>> | { skipped: true } | { error: true } = { skipped: true };
  try {
    // D-2026-0829-2 (C-7) found a THIRD live instance of this shape here
    // while adding the repo-wide guard for it: a plain create + catch-23505
    // cannot implement "claim, false on dup" inside an open transaction — a
    // caught error still aborts it (25P02 on every later statement in this
    // withOrg). See claimArAgentRun's header for the createMany cure.
    const claimed = await withOrg(CRON_ORG_ID, (tx) => claimArAgentRun(tx, CRON_ORG_ID, todayKey));
    if (claimed) {
      arAgent = await runArAgentForOrg(CRON_ORG_ID, now);
    }
  } catch (e) {
    captureError(e, { scope: "cron.billing.arAgent", extra: { orgId: CRON_ORG_ID } });
    arAgent = { error: true };
  }

  return { orgId: CRON_ORG_ID, green, yellow, red, flagged: actionLines.length, emailed, pushed, deliveryAttempted, deliveryFailed, overdueDerived, overdueDemoted, arAgent };
}
