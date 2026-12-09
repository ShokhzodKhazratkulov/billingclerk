/**
 * Daily QBO sync cron (Tier-3 #15). For every org that has connected QuickBooks
 * (has a qbo_realm_id in OrgConfig), it:
 *   1. pushes any Invoiced-but-unsynced Financials (invoiceStatus 'Invoiced',
 *      qboDocId null) up to QBO as invoices, and
 *   2. reads QBO balances back to mark paid invoices Paid here.
 *
 * DORMANT-SAFE: if QBO isn't configured (no app OAuth creds), it returns
 * {skipped:true} immediately — no DB scan, no behavior change. Likewise if no
 * org has connected, it just reports zero counts.
 *
 * Auth: Authorization: Bearer CRON_JOB_KEY.
 */
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { isQboConfigured, QBO_KEYS } from "@/lib/qbo/client";
import { pushInvoiceToQbo, shouldAttemptPush, syncPaymentsFromQbo } from "@/lib/qbo/invoice-sync";
import { pushSettlementBillToQbo } from "@/lib/qbo/bill-sync";
import { syncQboExpenses } from "@/lib/qbo/pnl-sync";
import { ensureTruckClasses } from "@/lib/qbo/class-sync";
import { QBO_MAX_ATTEMPTS } from "@/lib/qbo/sync-health";
import { BILLED_UNPAID_INVOICE_STATUSES } from "@/lib/invoice-status";
import { captureError } from "@/lib/observe";
import { monitorCron } from "@/lib/cron-monitor";
import { isCronJobRequestAuthorized } from "@/lib/cron-auth";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Adversarial-review F3: the first sync after an org connects QBO backfills the
// ENTIRE invoice + settlement history (sequential QBO calls, 20s timeout each) —
// at the platform's default function timeout that run dies after a handful of
// rows. 300s gives the backfill real headroom; partial progress is durable
// either way (each push commits its own write-back; idempotency layers adopt
// any orphaned POST next run).
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  if (!isCronJobRequestAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  return monitorCron("sync-qbo", async () => {
    // Dormant: with no app OAuth creds, do nothing at all.
    if (!isQboConfigured()) {
      return {
        result: NextResponse.json({
          skipped: true,
          reason: "QBO not configured",
        }),
        summary: { skipped: true },
      };
    }

  // OrgConfig + Financials are RLS-governed, so we can't scan connected orgs
  // globally under rls_app (no GUC → 0 rows). Enumerate orgs from non-governed
  // Organization (outside scope), then per org check its realmId + read unsynced
  // financials inside that org's withOrg tx. The QBO helpers open their own short
  // withOrg internally and interleave network fetch, so they're called outside.
  const orgs = await prisma.organization.findMany({ select: { id: true } });

  let connectedCount = 0;
  let pushed = 0;
  let pushFailed = 0;
  let paidMarked = 0;
  let paidChecked = 0;
  let paidFailed = 0;
  let billsPushed = 0;
  let billsFailed = 0;
  let expensePeriodsPulled = 0;
  let expensePeriodsFailed = 0;
  let orgErrors = 0;

  for (const { id: orgId } of orgs) {
    // ONE `now` per org iteration for both push loops' backoff gates — so the
    // lte-now filter never disagrees with itself mid-iteration (mirrors
    // process-jobs' single-`now` claim gate).
    const now = new Date();
    try {
      // Is this org connected to QBO? Read its realmId in-scope.
      const realm = await withOrg(orgId, (tx) =>
        tx.orgConfig.findUnique({ where: { orgId_key: { orgId, key: QBO_KEYS.realmId } }, select: { value: true } })
      );
      if (!realm) continue; // not connected → skip
      connectedCount++;

      // P2-2: ensure a QBO Class exists per truck the org runs (owner §4-2). Once
      // per org per run, fail-soft (never throws; per-truck faults swallowed), so a
      // non-Plus realm or a Class fault can't stall the invoice/Bill loops below.
      await ensureTruckClasses(orgId);

      // 1. Push Invoiced-but-unsynced financials (read the ids in-scope).
      // $0-gross rows are skipped CLIENT-SIDE via shouldAttemptPush — no push
      // call, no daily Error spam, no DB write — and the selection self-heals:
      // the run after the rate is fixed picks the row up automatically. The
      // 'Skipped' qboStatus is an ANNOTATION written by pushInvoiceToQbo for
      // the user-facing path's visibility, NEVER a selection filter here: a
      // `qboStatus: { not: "Skipped" }` WHERE is a Prisma NULL footgun (bare
      // SQL `<>`, no OR IS NULL) that excludes the NULL every never-pushed row
      // has — it would turn this push selection into a no-op.
      //
      // P2-4 dead-letter + backoff (both are POSITIVE / OR predicates — C-1 safe):
      //  - qboAttempts: { lt: QBO_MAX_ATTEMPTS } — a row that failed MAX consecutive
      //    times is DEAD-LETTERED (excluded here); it re-enters only via the manual
      //    retry endpoint, which resets qboAttempts to 0. qboAttempts is a
      //    non-nullable Int (DEFAULT 0), so `{ lt }` drops no NULLs.
      //  - OR [qboNextAttemptAt null, qboNextAttemptAt <= now] — a failed row backs
      //    off (1d, 2d, 4d, 7d cap) instead of re-attempting every daily run; a
      //    fresh/reset row has a null stamp (eligible now). The OR handles the
      //    nullable timestamp WITHOUT any `{not:}` footgun.
      const unsynced = await withOrg(orgId, (tx) =>
        tx.financials.findMany({
          where: {
            orgId,
            // Phase C: billed-and-unpaid set (Invoiced|Sent|Overdue), NOT "Invoiced"
            // alone. Once the daily billing cron auto-derives "Overdue", a past-due
            // unpushed invoice carries "Overdue" instead of "Invoiced" — an
            // "Invoiced"-only filter would silently DROP those rows from the QBO
            // push. qboDocId:null still restricts to never-pushed rows, so a Sent/
            // Overdue row that was already pushed (has a qboDocId) is still excluded.
            invoiceStatus: { in: [...BILLED_UNPAID_INVOICE_STATUSES] },
            qboDocId: null,
            qboAttempts: { lt: QBO_MAX_ATTEMPTS },
            OR: [{ qboNextAttemptAt: null }, { qboNextAttemptAt: { lte: now } }],
            // OWNER RULE (locked, adversarial FIX B): a COD load is never invoiced
            // — cash is collected at delivery — so it must never be pushed to QBO
            // as a receivable invoice. POSITIVE predicate through the required
            // Financials→Load relation (paymentMethod NOT NULL, "BILL" default —
            // no NULLs to drop; same style as billing-cron's Overdue promote).
            // Defense in depth: the loads route's cross-field guard (FIX A) already
            // prevents a COD row from holding a billed-unpaid status, and
            // pushInvoiceToQbo itself refuses COD too.
            load: { paymentMethod: "BILL" },
          },
          select: { id: true, grossRate: true, invoiceAccessorialCents: true },
        })
      );
      for (const fin of unsynced) {
        if (!shouldAttemptPush(fin)) continue; // $0 gross — skip client-side
        const res = await pushInvoiceToQbo(orgId, fin.id); // own withOrg + network inside
        if (res.ok && !res.skipped) pushed++;
        else if (!res.ok) pushFailed++;
      }

      // 2. Read QBO balances back to mark paid.
      const paid = await syncPaymentsFromQbo(orgId); // own withOrg + network inside
      paidChecked += paid.checked;
      paidMarked += paid.markedPaid;
      paidFailed += paid.failed;

      // 3. Push finalized settlements up as vendor Bills (P2-1). POSITIVE-predicate
      // selection (C-1 safe): status ∈ {Finalized, Paid} AND qboBillId null — a
      // Voided/Draft row is excluded by the `in` list (not by a nullable `{not:}`
      // on qboStatus, which is an annotation, never a filter). A ≤$0-payable row is
      // annotated Skipped INSIDE pushSettlementBillToQbo (no network); since it
      // never gets a qboBillId, it re-selects here every run but no-ops cheaply —
      // acceptable (rare) and self-heals if a later edit makes the payable positive.
      // P2-4 dead-letter + backoff (same positive/OR predicates as the invoice loop
      // above — C-1 safe): `qboAttempts < QBO_MAX_ATTEMPTS` excludes dead-lettered
      // Bills (retried only via the manual endpoint, which resets the counter), and
      // the qboNextAttemptAt OR-gate backs a failed Bill off (1d→7d cap) instead of
      // re-pushing it every daily run. qboAttempts is non-nullable (DEFAULT 0) so
      // `{ lt }` drops no NULLs; the OR handles the nullable timestamp without a
      // `{not:}`.
      const unbilled = await withOrg(orgId, (tx) =>
        tx.settlement.findMany({
          where: {
            orgId,
            status: { in: ["Finalized", "Paid"] },
            qboBillId: null,
            qboAttempts: { lt: QBO_MAX_ATTEMPTS },
            OR: [{ qboNextAttemptAt: null }, { qboNextAttemptAt: { lte: now } }],
          },
          select: { id: true },
          // F3: cap per-run work so the first-connect backfill can't blow the
          // function budget or QBO's throttle in one run. Oldest first =
          // deterministic drain; the daily cron + the post-finalize hook keep
          // the steady-state backlog at ~zero, so the cap only bites during
          // backfill and clears it within days.
          orderBy: { periodEnd: "asc" },
          take: 50,
        })
      );
      for (const s of unbilled) {
        const res = await pushSettlementBillToQbo(orgId, s.id); // own withOrg + network inside
        if (res.ok && !res.skipped) billsPushed++;
        else if (!res.ok && !res.skipped) billsFailed++;
      }

      // 4. P2-5 expense read-back: pull QBO's ProfitAndLoss expenses (by account +
      // Class) into the read-only per-period cache so TMS dashboards can show true
      // net P&L (revenue + driver pay from TMS, operating expenses from QBO). Month-
      // granularity mirror; current + prior month are both pulled every run so a
      // late-arriving bank-feed transaction posting into last month is captured as
      // it settles. NEVER throws (own withOrg + network inside, per-period try/catch).
      const exp = await syncQboExpenses(orgId, now);
      expensePeriodsPulled += exp.pulled;
      expensePeriodsFailed += exp.failed;
    } catch (e) {
      captureError(e, { scope: "cron.syncQbo", extra: { orgId } });
      orgErrors++;
      // Keep going for the other orgs.
    }
  }

  const responseBody = {
      orgs: connectedCount,
      pushed,
      pushFailed,
      paidChecked,
      paidMarked,
      paidFailed,
      billsPushed,
      billsFailed,
      expensePeriodsPulled,
      expensePeriodsFailed,
    };
    return {
      result: NextResponse.json(responseBody),
      failed:
        orgErrors > 0 ||
        pushFailed > 0 ||
        paidFailed > 0 ||
        billsFailed > 0 ||
        expensePeriodsFailed > 0,
      summary: { ...responseBody, orgErrors },
    };
  });
}
