/**
 * AR-agent — the cron stage (Stage 3, part e). Orchestrates ONE org's AR
 * collections pass: config → data → risk → per-invoice ladder → GROUP BY BROKER →
 * write AgentActions → expire stale → auto-execute (within autonomy + caps). Called
 * from the daily billing cron AFTER the Overdue promote/demote + ArSnapshot + digest.
 *
 * CONSOLIDATED PER-BROKER DUNNING (owner-approved grain change): the per-invoice
 * ladder (proposeForInvoice) is STILL the level authority — cooldowns, never-
 * downgrade, staleness bumps, lowConfidence caps all stay per-invoice. But instead
 * of ONE AgentAction per invoice, we GROUP a broker's proposed invoices into ONE
 * broker proposal (entityType "Customer", entityId customerId): its level is the MAX
 * across the broker's proposed invoices (any L4 → the whole broker proposal is L4
 * flag-for-call, no email), its statement lists every proposed invoice with a total.
 * The executor fans the one send out into one DunningEvent per covered invoice, so
 * per-invoice history keeps working. Real collections practice: ONE email per broker.
 *
 * SERVER-ONLY: db/with-org/execute. Never import from a client bundle (C-8).
 *
 * KILL SWITCH first (C-2): config.enabled===false → return immediately, no reads,
 * no writes, no sends. Independent of autonomy.
 *
 * IDEMPOTENCY (C-7): a cron rerun the SAME UTC day must not double-propose. Dedupe
 * is now PER-BROKER-PER-DAY (grain change): we skip proposing for a broker if a
 * Proposed broker action already exists for that customerId, OR any broker action
 * for that customerId was created today (any status) — so a rerun after auto-execute
 * doesn't re-propose what already sent. Stale Proposed rows older than
 * STALE_PROPOSAL_DAYS are Expired (they re-propose fresh next run). The expiry step
 * ALSO supersedes still-Proposed OLD-GRAIN rows (entityType "Financials") so the
 * first consolidated run cleanly replaces per-invoice proposals. Positive predicates (C-1).
 *
 * MONEY (C-5): integer cents flow through untouched, totals SUMMED as integer cents;
 * templates format at the edge.
 */
import "server-only";
import { withOrg } from "@/lib/with-org";
import { logAction, systemActor } from "@/lib/audit";
import { daysUntilDue, dayNumberUTC } from "@/lib/date-utils";
import { computeBrokerRisk, type PaidInvoiceRow, type OpenInvoiceRow } from "@/lib/ar-agent/risk";
import {
  proposeForInvoice,
  CHASEABLE_STATUSES,
  type OpenInvoice,
  type PriorSend,
  type ActivePause,
} from "@/lib/ar-agent/propose";
import {
  renderDunningTemplate,
  type DunningContext,
  type DunningLineItem,
  type DunningLevel,
  type BrokenPromiseContext,
} from "@/lib/ar-agent/templates";
import { getArAgentConfig } from "@/lib/ar-agent/config";
// R11: `ar-agent/execute.ts` (the legacy decide/execute engine) is deleted; the
// agent identity and the payload type always lived in `dunning-payload.ts` and
// were only re-exported through it.
import { AR_AGENT, type DunningPayload } from "@/lib/ar-agent/dunning-payload";
import {
  countsTowardCooldown,
  countsTowardEscalationLevel,
} from "@/lib/ar-agent/outcome";
import { buildBrokerReasoning } from "@/lib/ar-agent/proposal-text";
import { boundedAgentRunErrorCode, finishAgentRun, startAgentRun, type AgentRunTrigger } from "@/lib/inbox/agent-run";
import { closeStaleDunningCards, writeDunningCards } from "@/lib/ar-agent/dunning-cards";
import { collectibleArBalanceCents } from "@/lib/ar-agent/open-invoice";
import { invoiceFaceValueCents } from "@/lib/money";

/** One org's AR-agent stage result (surfaced in the cron response). */
export interface ArAgentRunResult {
  orgId: string;
  enabled: boolean;
  proposed: number;
  expired: number;
  /**
   * Proposed/Edited consolidated cards Expired this run because their frozen payload
   * no longer matches the broker's LIVE chaseable set (a covered invoice was paid/
   * voided/method-excluded, or the proposable set grew). Distinct from `expired`
   * (age + old-grain). Broken out so the cron response shows content-staleness healing
   * separately. See the STALE-CONTENT expiry step.
   */
  expiredStaleContent: number;
  /** "Sending" rows completed by reconcile FROM THE SEND LEDGER (finalize.ts §E). */
  reconciled: number;
  /** ACTIVE ArFollowUps whose pausedUntil day passed → flipped to "lapsed" this run (R3). */
  lapsed: number;
  /** Auto-executes whose ledger says the provider ACCEPTED the message. */
  autoExecuted: number;
  /**
   * Auto-executes that produced an `unknown` — the message may or may not have
   * gone out and no provider confirmed it. Broken out from `autoExecuted`
   * deliberately (R2, §G): reporting an unconfirmed send as "executed" is the
   * same lie in the run summary that the ledger fix exists to remove.
   */
  autoUnconfirmed: number;
  autoSkipped: number;
  /** Leftover Proposed rows NOT auto-executed because their broker has an ACTIVE
   *  follow-up pause (R3 FIX 1b — skippedReason "paused" at the send layer). */
  autoSkippedPaused: number;
  skippedReason?: string;
}

/**
 * Run the AR-agent stage for one org. Best-effort by construction — the caller
 * (billing cron) wraps this in try/catch so a throw here never breaks Overdue
 * promotion, but we also guard internally.
 *
 * AgentRun TELEMETRY (Phase 2B, plan §6.3 / line 1227) brackets the whole pass:
 * a `Running` row at entry, flipped to `Succeeded`/`Failed` at exit. It lives
 * OUTSIDE every per-card transaction on purpose — a run must be observed even
 * when its cards fail — and it is fail-open (`startAgentRun` returns `null`
 * rather than throwing), so telemetry can never be the reason a collections
 * pass does not happen. The KILL-SWITCH exit is bracketed too, and closes as
 * `Skipped`: "the operator turned it off" and "it never ran" are different
 * health facts and §6.3 distinguishes them.
 *
 * @param orgId    the tenant
 * @param now      the frozen run instant (shared with the rest of the cron iteration)
 * @param trigger  which path started this run — "cron" from the billing cron,
 *                 "manual" from POST /api/ar-agent/run. Health windows differ
 *                 per plan §6.3, so this is a PARAMETER, never inferred.
 */
export async function runArAgentForOrg(
  orgId: string,
  now: Date,
  trigger: AgentRunTrigger = "cron"
): Promise<ArAgentRunResult> {
  const runId = await startAgentRun({ orgId, agent: AR_AGENT, trigger, now });
  try {
    const result = await runArAgentPass(orgId, now, runId);
    await finishAgentRun({
      orgId,
      runId,
      status: result.enabled ? "Succeeded" : "Skipped",
      now: new Date(),
    });
    return result;
  } catch (e) {
    await finishAgentRun({
      orgId,
      runId,
      status: "Failed",
      now: new Date(),
      errorCode: boundedAgentRunErrorCode(e),
    });
    throw e;
  }
}

/** The pass itself. Split from `runArAgentForOrg` only so the telemetry bracket
 *  above is a single, auditable try/catch around ALL of it — including the
 *  kill-switch return, which must still be observed. */
async function runArAgentPass(
  orgId: string,
  now: Date,
  runId: string | null
): Promise<ArAgentRunResult> {
  void runId;
  const base: ArAgentRunResult = {
    orgId,
    enabled: true,
    proposed: 0,
    expired: 0,
    expiredStaleContent: 0,
    reconciled: 0,
    lapsed: 0,
    autoExecuted: 0,
    autoUnconfirmed: 0,
    autoSkipped: 0,
    autoSkippedPaused: 0,
  };

  // KILL SWITCH — check first, exit before any read/write (C-2).
  const config = await getArAgentConfig(orgId);
  if (!config.enabled) {
    return { ...base, enabled: false, skippedReason: "kill_switch" };
  }

  // 0) RECONCILE — R11 REMOVED THE LEGACY CALL, AND THAT IS THE POINT.
  //
  //    The legacy `reconcileSendingActions` re-read `AgentAction` rows stuck in
  //    `Sending` and completed their ledger from the `GmailSendAttempt` rows.
  //    That state no longer exists: the send lease, the `Processing` command and
  //    the settle now live on `InboxItem` / `InboxCommand`, and the spine's own
  //    reconciler (`src/lib/inbox/reconcile.ts`, driven by the tick hook in
  //    `reconcile-hook.ts`) owns exactly this job, with the SAME rules ported —
  //    `Processing` + `dispatchedAt IS NULL` ⇒ `Rejected/never_dispatched`;
  //    `Processing` + `dispatchedAt` set ⇒ `Unknown`, never retried; and NOTHING
  //    is written to a row whose send lease has not expired.
  //
  //    Keeping the legacy call would have been strictly worse than deleting it:
  //    after the flip there are no `AgentAction` rows for it to reconcile, so it
  //    would report a truthful-looking `reconciled: 0` forever while the rows
  //    that actually need reconciling sat on a table it never reads.
  base.reconciled = 0;

  // 0.5) FOLLOW-UP PASS (R3): read the org's ACTIVE ArFollowUps, then LAPSE any whose
  //      pause window has closed BEFORE proposing this run.
  //       - still-active (pausedUntil day ≥ today) → build the per-broker SKIP set the
  //         proposer honors (C-2: the pause is enforced server-side in propose.ts).
  //       - just-lapsed (pausedUntil day < today) → flip status active→"lapsed" (a
  //         guarded, idempotent updateMany — C-1 positive predicate on the NOT-NULL
  //         pausedUntil, never {not:}); a lapsed PROMISE also seeds this broker's
  //         broken-promise context so a re-chase names the missed commitment.
  //      One active pause per broker (approveReplyAction releases the prior on each new
  //      promise/hold), so a broker maps to at most one entry in each map.
  const todayDay = dayNumberUTC(now);
  const activePauseByBroker = new Map<string, ActivePause>();
  const brokenPromiseByBroker = new Map<string, BrokenPromiseContext>();
  const followUps = await withOrg(orgId, (tx) =>
    tx.arFollowUp.findMany({
      where: { orgId, status: "active" },
      select: { id: true, customerId: true, kind: true, pausedUntil: true, promisedDate: true },
    })
  );
  const lapsedIds: string[] = [];
  for (const fu of followUps) {
    if (dayNumberUTC(new Date(fu.pausedUntil)) >= todayDay) {
      // Still paused — skip this broker (latest wins; a broker has ≤1 active row).
      activePauseByBroker.set(fu.customerId, { pausedUntil: fu.pausedUntil });
    } else {
      // Window closed → lapse it, and (for a promise) remember the missed date so a
      // resumed chase opens with the deterministic broken-promise sentence.
      lapsedIds.push(fu.id);
      if (fu.kind === "promise") {
        brokenPromiseByBroker.set(fu.customerId, { promisedDate: fu.promisedDate });
      }
    }
  }
  if (lapsedIds.length > 0) {
    base.lapsed = await withOrg(orgId, async (tx) => {
      // Guarded: only rows STILL active flip (a concurrent release/relapse hits fewer
      // rows — idempotent, never double-counts). id-scoped to exactly what we read.
      const res = await tx.arFollowUp.updateMany({
        where: { orgId, status: "active", id: { in: lapsedIds } },
        data: { status: "lapsed" },
      });
      if (res.count > 0) {
        await logAction(
          systemActor(orgId, "ar-agent"),
          {
            action: "ar_agent.followups_lapsed",
            entityType: "Organization",
            entityId: orgId,
            changes: { after: { lapsed: res.count } },
            route: "GET /api/cron/billing",
          },
          tx
        );
      }
      return res.count;
    });
  }

  // 1) EXPIRE Proposed rows that must not survive into this run:
  //    (a) STALE rows older than STALE_PROPOSAL_DAYS (any grain) — they re-propose
  //        fresh with current numbers below (positive predicate: status="Proposed"
  //        AND createdAt < cutoff).
  //    (b) OLD-GRAIN rows — the pre-consolidation per-invoice proposals, entityType
  //        "Financials". The consolidated grain writes entityType "Customer", so ANY
  //        still-Proposed "Financials" row is a superseded per-invoice proposal; the
  //        first consolidated run expires them cleanly (regardless of age) so the
  //        Inbox never shows both a per-invoice AND a per-broker proposal for the same
  //        broker. This is a one-time migration in code (zero rows once drained), but
  //        the predicate is permanent + harmless.
  //    Audited once with a per-cause breakdown when any expired.
  //
  //    BOTH SWEEPS LIVE IN proposal-hygiene.ts NOW (brief decision D1). They were
  //    predicate-scoped `updateMany`s, which return `{count}` and no ids, so the
  //    projection dual-write had nothing to key on; D1 adopts "A — restructure",
  //    and the restructured loop sits beside the stale-content pass it copies.
  //    Same predicates, same order, same audit row, same count.
  //    R11 DELETED THIS STAGE, deliberately, and it is a behaviour change worth
  //    stating out loud rather than burying:
  //
  //    (a) THE OLD-GRAIN SWEEP is gone with the table. There is no pre-
  //        consolidation `entityType: "Financials"` row on the spine to drain;
  //        the migration renamed those rows into `AgentActionArchive` and no
  //        producer can write another.
  //    (b) THE 7-DAY AGE EXPIRY IS GONE ON PURPOSE. On the spine, age PROMOTES a
  //        tier (`escalatedAt` — "never a silent expiry", `schema.prisma`) and
  //        `Resolved` is the only terminal state, writable only from an observed
  //        domain read (contract §6). An undecided dunning draft quietly
  //        vanishing after seven days is precisely the "the queue hid work from
  //        me" failure this whole rebuild exists to end: the invoice is still
  //        unpaid, so the card is still true. It now stays visible, and the
  //        stale-content close below is what removes it when it stops being true.
  base.expired = 0;

  // 2) FETCH the data for risk + proposals in ONE withOrg tx (all RLS-governed).
  //    - paidRows: PAID invoices with a due+paid date (broker behavior sample)
  //    - open loads: chaseable (Invoiced|Sent|Overdue) + unpaid, WITH their broker
  //    - dunning history for those open invoices (prior SENT touches)
  const data = await withOrg(orgId, async (tx) => {
    // The sending org's display name (invoice-header identity for the templates).
    // Organization is NOT RLS-governed (bootstrap table) but reading it inside the
    // tx is harmless; scoped by id so it's this org's name.
    const org = await tx.organization.findFirst({ where: { id: orgId }, select: { name: true } });

    // Paid history — positive predicates (invoiceStatus="Paid"), only rows that
    // carry a customerId (the proposer keys on it). paidAmountCents rides along
    // NULL-safe (risk.ts excludes NULLs from short-pay; never coerces to 0).
    // OWNER RULE (locked): EXCLUDE COD from the paid-history sample too. A COD
    // load's "Paid" status reflects cash collected at delivery, so its dueDate→
    // paidDate would read as a same-day (0-days-late) payment — feeding those fake
    // on-time payments into computeBrokerRisk would poison the broker's median-
    // days-late profile and make a truly slow-paying broker look punctual. The
    // AR agent must reason only over BILL invoices. Positive predicate (C-1).
    const paidFin = await tx.financials.findMany({
      where: { orgId, invoiceStatus: "Paid", load: { customerId: { not: null }, paymentMethod: "BILL" } }, // prisma-not-ok: customerId nullable but we WANT to drop null-customer loads (they can't be per-broker scored)
      select: {
        grossRate: true,
        invoiceAccessorialCents: true,
        paidAmountCents: true,
        dueDate: true,
        paidDate: true,
        load: { select: { customerId: true } },
      },
    });
    const paidRows: PaidInvoiceRow[] = paidFin
      .filter((f) => f.load?.customerId)
      .map((f) => ({
        customerId: f.load!.customerId as string,
        dueDate: f.dueDate,
        paidDate: f.paidDate,
        paidAmountCents: f.paidAmountCents,
        grossRate: invoiceFaceValueCents(f.grossRate, f.invoiceAccessorialCents),
      }));

    // Open (chaseable + unpaid) loads with their broker + financials. paidDate:null
    // is the positive-predicate open filter (C-1 — never {not:} on the nullable).
    const openLoads = await tx.load.findMany({
      where: {
        orgId,
        customerId: { not: null }, // prisma-not-ok: drop null-customer loads (no broker to dun / score)
        // OWNER RULE (locked): the AR agent chases BILL invoices ONLY. A COD load
        // is collected as cash at delivery and settled with the driver off-system,
        // so it must NEVER be dunned — exclude it from the open (chaseable) set with
        // a positive predicate (C-1: paymentMethod is NOT NULL, "BILL" default).
        paymentMethod: "BILL",
        financials: {
          invoiceStatus: { in: [...CHASEABLE_STATUSES] as string[] },
          paidDate: null,
        },
      },
      select: {
        id: true,
        customerId: true,
        loadNumber: true,
        customerName: true,
        financials: {
          select: { id: true, grossRate: true, invoiceAccessorialCents: true, paidAmountCents: true, writeOffCents: true, invoiceStatus: true, paidDate: true, dueDate: true, invoiceNumber: true },
        },
      },
    });

    const financialsIds = openLoads.map((l) => l.financials?.id).filter((x): x is string => Boolean(x));

    // Prior dunning history for those open invoices — ALL events, we filter to
    // SENT in JS (the proposer keys never-downgrade/cooldown on SENT touches only).
    const events =
      financialsIds.length > 0
        ? await tx.dunningEvent.findMany({
            where: { orgId, financialsId: { in: financialsIds } },
            select: { financialsId: true, level: true, outcome: true, sentAt: true },
          })
        : [];

    return { paidRows, openLoads, events, orgName: org?.name ?? "Your carrier" };
  });

  // Open exposure per broker (billed-unpaid gross) for the risk profile.
  const openRows: OpenInvoiceRow[] = data.openLoads
    .filter((l) => l.customerId && l.financials)
    .map((l) => ({
      customerId: l.customerId as string,
      grossRate: collectibleArBalanceCents(l.financials!),
    }))
    .filter((row): row is OpenInvoiceRow => row.grossRate !== null);

  const riskByBroker = computeBrokerRisk(data.paidRows, openRows);

  // Bucket prior dunning events per financialsId (R2, G-Δ3). TWO different
  // questions, TWO different predicates — never one `=== "sent"` filter serving
  // both, which is the C-17 shape this rewrite exists to kill:
  //   · the ARRAY is the COOLDOWN set (countsTowardCooldown → accepted|unknown):
  //     "might something have landed in front of this broker recently?"
  //   · each entry's `reached` is the LADDER set (countsTowardEscalationLevel →
  //     accepted|recorded): "can we PROVE this touch arrived?" Only that may
  //     ratchet the never-downgrade floor or the staleness bump.
  //   · priorLevel3Cycles counts REACHED level-3 rows only: an ambiguous final
  //     notice must never promote a broker to "call them".
  const sentByFin = new Map<string, PriorSend[]>();
  const level3CyclesByFin = new Map<string, number>();
  for (const ev of data.events) {
    const cools = countsTowardCooldown(ev.outcome);
    const reached = countsTowardEscalationLevel(ev.outcome);
    // An event that belongs to NEITHER set (failed / not-sent / both skips) is a
    // provable non-send: it must leave no cooldown, no ladder ratchet and no cap
    // consumption, so it is dropped entirely and the invoice re-proposes freely.
    if (!cools && !reached) continue;
    const arr = sentByFin.get(ev.financialsId) ?? [];
    arr.push({ level: ev.level, sentAt: ev.sentAt, cools, reached });
    sentByFin.set(ev.financialsId, arr);
    if (reached && ev.level === 3) {
      level3CyclesByFin.set(ev.financialsId, (level3CyclesByFin.get(ev.financialsId) ?? 0) + 1);
    }
  }

  // 3) PER-INVOICE LADDER, then GROUP BY BROKER.
  //    (a) Run proposeForInvoice per open invoice — UNCHANGED level authority
  //        (cooldown/never-downgrade/staleness/lowConfidence-cap all per-invoice).
  //        Collect each proposed invoice's line item + its per-invoice level under
  //        its broker.
  //    (b) Fold each broker's proposed invoices into ONE broker proposal: level =
  //        MAX per-invoice level, statement = every proposed invoice, total = SUM of
  //        integer cents (C-5 — never a float).
  const perBroker = new Map<
    string,
    { brokerName: string; items: DunningLineItem[]; maxLevel: DunningLevel; reasonings: string[] }
  >();
  for (const load of data.openLoads) {
    const fin = load.financials;
    if (!fin || !load.customerId) continue;
    const openCents = collectibleArBalanceCents(fin);
    if (openCents === null) continue;
    const inv: OpenInvoice = {
      financialsId: fin.id,
      customerId: load.customerId,
      invoiceStatus: fin.invoiceStatus,
      paidDate: fin.paidDate,
      dueDate: fin.dueDate,
      grossRateCents: openCents,
      priorSends: sentByFin.get(fin.id) ?? [],
      priorLevel3Cycles: level3CyclesByFin.get(fin.id) ?? 0,
    };
    // Pass the broker's ACTIVE pause (R3): a still-in-force promise/dispute hold makes
    // the proposer return null (C-2 — enforced here, not just displayed). A pause that
    // lapsed THIS run is already out of activePauseByBroker, so the invoice re-proposes.
    const proposal = proposeForInvoice(
      inv,
      riskByBroker.get(load.customerId),
      now,
      activePauseByBroker.get(load.customerId)
    );
    if (!proposal) continue; // paused / within norm / cooldown / never-downgrade — not listed

    const daysPastDue = -(daysUntilDue(fin.dueDate, now) ?? 0); // positive = overdue
    const item: DunningLineItem = {
      financialsId: fin.id,
      invoiceNumber: fin.invoiceNumber,
      loadNumber: load.loadNumber,
      loadId: load.id,
      grossRateCents: openCents,
      dueDate: fin.dueDate,
      daysPastDue,
      perInvoiceLevel: proposal.level,
    };
    const bucket = perBroker.get(load.customerId);
    if (bucket) {
      bucket.items.push(item);
      bucket.maxLevel = Math.max(bucket.maxLevel, proposal.level) as DunningLevel;
      bucket.reasonings.push(proposal.reasoning);
    } else {
      perBroker.set(load.customerId, {
        brokerName: load.customerName,
        items: [item],
        maxLevel: proposal.level,
        reasonings: [proposal.reasoning],
      });
    }
  }

  // Build ONE broker proposal payload per broker with ≥1 proposed invoice.
  const proposals: Array<{ customerId: string; reasoning: string; payload: DunningPayload }> = [];
  for (const [customerId, bucket] of perBroker) {
    // MONEY (C-5): sum billed cents across the covered invoices as INTEGER cents.
    const totalCents = bucket.items.reduce((sum, it) => sum + it.grossRateCents, 0);
    // R3 broken-promise: if this broker's promise-to-pay lapsed THIS run, thread the
    // missed date into the context so the email opens with the deterministic
    // "we noted your commitment for <date>" sentence (code-built — templates.ts owns
    // the phrasing; no LLM; NO level jump — the ladder level is unchanged authority).
    const brokenPromise = brokenPromiseByBroker.get(customerId);
    const context: DunningContext = {
      level: bucket.maxLevel, // any L4 among items ⇒ maxLevel is 4 ⇒ whole proposal is L4 flag-for-call
      brokerName: bucket.brokerName,
      orgName: data.orgName,
      items: bucket.items,
      totalCents,
      ...(brokenPromise ? { brokenPromise } : {}),
    };
    const draft = renderDunningTemplate(context);
    const reasoning = buildBrokerReasoning(bucket.items, bucket.maxLevel, totalCents);
    proposals.push({
      customerId,
      reasoning,
      payload: {
        // Representative covered invoice for the audit entityId + back-compat; the
        // executor fans events over every context.items[].financialsId.
        financialsId: bucket.items[0].financialsId,
        customerId,
        level: bucket.maxLevel,
        context,
        subject: draft.subject,
        body: draft.body,
      },
    });
  }

  // 3.5) STALE-CONTENT CLOSE, then 4) WRITE. Both live in `./dunning-cards.ts` —
  //    the seam between DERIVATION (everything above: risk, ladder, cooldowns,
  //    caps, pauses, templates — all side-effect-free) and the ONE place the AR
  //    agent writes the spine. See that module for why the close and the write
  //    must share a single fingerprint definition (C-17, with an outbound email
  //    on the end of it).
  base.expiredStaleContent = await closeStaleDunningCards(orgId, proposals, now);
  const created = await writeDunningCards(orgId, proposals, now);
  base.proposed = created.length;

  // 5) AUTO-EXECUTE — R11 DELETED THE STAGE.
  //
  //    It drove `AgentAction` rows through `ar-agent/execute.ts`, which is gone
  //    with the legacy decide path. Two facts make the deletion the honest move
  //    rather than a capability loss:
  //
  //    · It has been INERT in production the whole time. `autoSendCeiling` is 0
  //      on the draft-only autonomy the org runs, so the measured behaviour is
  //      unchanged: zero sends before, zero sends after.
  //    · Owner ruling D7 forbids the shape it would have to become: "may a
  //      graph-originated proposal enter the AR auto-execute lane? NO, in v1, no
  //      exceptions." Re-pointing it at `InboxItem` would build exactly the lane
  //      D7 refuses, so it is not re-pointed.
  //
  //    The counters stay in the result shape at 0 so `/api/cron/billing`'s
  //    response contract and its tests keep their columns; a silently absent key
  //    reads as "not measured", which is worse than a measured zero.
  return base;
}
