/**
 * Settlement statements API (P1). The owner can:
 *  - GET  /api/settlements                 → list statements (optionally ?driverId=)
 *  - GET  /api/settlements?id=<id>         → one statement WITH its lines
 *  - POST /api/settlements                 → preview OR create a statement for a
 *                                            driver+period (load lines auto-pulled
 *                                            from delivered loads; deductions/
 *                                            advances supplied by the caller)
 *  - PATCH /api/settlements                → finalize / record payout / dispute
 *
 * Settlement + SettlementLine + AuditLog are RLS-governed → all DB work runs in
 * one withOrg(org.orgId) tx, and audit writes share that tx (drivers route pattern).
 */
import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { parseDateDayStrict } from "@/lib/date-utils";
import { settlementEligibilityPeriod } from "@/lib/settlement-date-codec";
import { requireRole } from "@/lib/require-role";
import { parseOr400, settlementUpdateSchema } from "@/lib/validation";
import { logActionCritical } from "@/lib/audit-critical";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { isDeadlockDetected } from "@/lib/prisma-errors";
import {
  totalsFor,
  canTransition,
  drawWouldOvershoot,
} from "@/lib/settlement";
import { payrollIdFor } from "@/lib/statement";
import { sendStatementEmail } from "@/lib/statement-email";
import { isQboConfigured } from "@/lib/qbo/client";
import { pushSettlementBillToQbo, billDocNumber } from "@/lib/qbo/bill-sync";
import { applyWaveDFinalize, precheckWaveDFinalize, reverseWaveDVoid } from "./finalize-sources";
import {
  buildCodPolicySnapshotForFinalize,
  parseCodSourceSnapshot,
  SettlementProposalError,
} from "@/lib/settlement-assembly";
import {
  codCollectedCeilingCents,
} from "@/lib/settlement-policy";
import {
  hasLaterLedgerDependency,
  prepareFinalizeLedger,
  settlementResponse,
  settlementPeriodBlockerJson,
  validateFinalizePeriod,
} from "@/lib/settlement-ledger";
import {
  claimSettlementSourcesTx,
  releaseSettlementSourcesTx,
  resolveSettlementSourcesTx,
  SettlementClaimRaceError,
  SettlementTripSourceError,
} from "@/lib/settlement-trip";
import { createSettlement, getSettlements } from "./read-create";

type Settlement409LogSubject = {
  settlementId: string;
  periodStart: string;
  periodEnd: string;
  status?: string;
  driverId?: string;
};

function settlement409Subject(row: {
  id: string;
  periodStart: Date;
  periodEnd: Date;
  status?: string | null;
  driverId?: string | null;
}): Settlement409LogSubject {
  return {
    settlementId: row.id,
    periodStart: row.periodStart.toISOString(),
    periodEnd: row.periodEnd.toISOString(),
    ...(row.status ? { status: row.status } : {}),
    ...(row.driverId ? { driverId: row.driverId } : {}),
  };
}

function logExpectedSettlement409(
  code: string,
  current: Parameters<typeof settlement409Subject>[0],
  blocker?: Parameters<typeof settlement409Subject>[0]
) {
  console.info("settlement.expected_409", {
    code,
    current: settlement409Subject(current),
    ...(blocker ? { blocker: settlement409Subject(blocker) } : {}),
  });
}

function outOfOrderLedgerMessage(blocker: { status: string; periodStart: Date; periodEnd: Date }): string {
  const period = `${blocker.periodStart.toISOString().slice(0, 10)}–${blocker.periodEnd.toISOString().slice(0, 10)}`;
  if (blocker.status === "Paid") {
    return `A later Paid statement for ${period} has a non-zero or legacy carry-forward dependency. This earlier Draft cannot be inserted without rewriting paid history, so it remains blocked for an explicit accounting correction.`;
  }
  return `A later ${blocker.status} statement for ${period} already depends on this carry-forward. Void and reissue later statements in reverse chronological order before finalizing this earlier Draft.`;
}

function auditValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  return value ?? null;
}

export async function GET(request: NextRequest) {
  return getSettlements(request);
}

export async function POST(request: NextRequest) {
  return createSettlement(request);
}

export async function PATCH(request: NextRequest) {
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;
  try {
    const data = parseOr400(settlementUpdateSchema, await request.json());
    if (data instanceof NextResponse) return data;
    const { id, ...rest } = data;

    const result = await withOrg(org.orgId, async (tx) => {
      // Global settlement lock order: Driver → current Settlement → any other
      // Settlement rows. Discovering driverId is deliberately NON-locking and
      // is followed by authoritative re-read after both locks. The old order
      // (current Settlement → Driver, then finalize locked other Settlements)
      // deadlocked against void: finalize held Draft B + Driver and waited for
      // Finalized A, while void held A and waited for the Driver.
      const discovered = await tx.settlement.findFirst({
        where: { id, orgId: org.orgId },
        select: { driverId: true },
      });
      if (!discovered) return { notFound: true as const };
      await tx.$queryRaw`SELECT id FROM "Driver" WHERE id = ${discovered.driverId} AND "orgId" = ${org.orgId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "Settlement" WHERE id = ${id} AND "orgId" = ${org.orgId} FOR UPDATE`;
      const current = await tx.settlement.findFirst({
        where: { id, orgId: org.orgId },
        include: { lines: true },
      });
      if (!current) return { notFound: true as const };

      const toStatus = rest.status ?? current.status;
      // Enforce the state machine: reject any illegal status move (e.g. Paid→Draft).
      if (!canTransition(current.status, toStatus)) {
        return { illegal: { from: current.status, to: toStatus } };
      }

      const patch: Record<string, unknown> = {};
      if (rest.notes !== undefined) patch.notes = rest.notes;
      const auditBefore: Record<string, unknown> = {};
      const auditAfter: Record<string, unknown> = {};
      if (rest.notes !== undefined) {
        auditBefore.notes = auditValue(current.notes);
        auditAfter.notes = auditValue(rest.notes);
      }
      const voidReason = typeof rest.voidReason === "string" ? rest.voidReason.trim() : "";
      if (toStatus === "Voided" && current.status !== "Voided" && voidReason.length === 0) {
        return { missingVoidReason: true as const };
      }

      // Whether THIS PATCH performed the Draft→Finalized transition — the ONLY
      // branch that auto-emails the driver (fired post-tx below).
      let didFinalize = false;

      // --- FINALIZE: Draft → Finalized. Freeze + consume the loads atomically. ---
      if (current.status === "Draft" && toStatus === "Finalized") {
        const sourcePeriod = settlementEligibilityPeriod(
          current.periodStart.toISOString().slice(0, 10),
          current.periodEnd.toISOString().slice(0, 10)
        );
        if (!sourcePeriod) {
          throw new RangeError("Stored settlement period could not be resolved");
        }
        const sources = await resolveSettlementSourcesTx({
          tx,
          orgId: org.orgId,
          driverId: current.driverId,
          periodStart: sourcePeriod.start,
          periodEnd: sourcePeriod.end,
          lines: current.lines,
        });

        const periodIssue = await validateFinalizePeriod(tx, current);
        if (periodIssue?.kind === "overlap") {
          logExpectedSettlement409("settlement_period_overlap", current, periodIssue.blocker);
          return { overlapping: periodIssue.blocker };
        }
        if (periodIssue?.kind === "earlier-draft") {
          logExpectedSettlement409("earlier_draft_blocks_finalize", current, periodIssue.blocker);
          return { earlierDraft: periodIssue.blocker };
        }

        // Claims require a typed confirmation before finalize.
        const unconfirmedProposal = current.lines.find(
          (line) => line.sourceType === "claim" && !line.overrideReason
        );
        if (unconfirmedProposal) return { unconfirmedProposal: true as const };

        // COD requires the owner to record what cash actually came back from the
        // driver (owner rule). Previously COD finalized silently at its
        // policy-resolved amount, so a real-money deduction could ship without
        // anyone ever opening Review lines. overrideReason is the existing
        // per-line confirmation channel (same as claims) — the finalize dialog
        // stamps it, so its presence IS the owner's acknowledgement. Structured
        // (not a bare 409 string) because the client opens a reconcile dialog
        // from it and needs the per-load cash figures to render.
        const unreconciledCod = current.lines.filter(
          (line) => line.sourceType === "cod" && !line.overrideReason
        );
        if (unreconciledCod.length > 0) {
          return {
            unreconciledCod: unreconciledCod.map((line) => {
              const snapshot = parseCodSourceSnapshot(line.sourceSnapshot);
              return {
                lineId: line.id,
                loadId: line.loadId,
                label: line.label,
                loadNumber: snapshot?.loadNumber ?? null,
                // The cash the driver collected at delivery = the ceiling the
                // owner may record against this load.
                collectedCents: snapshot ? codCollectedCeilingCents(snapshot) : 0,
                // Policy prefill — what the dialog seeds the input with.
                proposedCents: line.amountCents,
              };
            }),
          } as const;
        }
        const codPolicySnapshot = await buildCodPolicySnapshotForFinalize({
          tx,
          orgId: org.orgId,
          proposalSchemaVersion: current.proposalSchemaVersion,
          lines: current.lines,
          loadIds: sources.coverageLoadIds,
        });
        const ledger = await prepareFinalizeLedger(tx, current);
        if ("orderBlocker" in ledger) {
          logExpectedSettlement409("out_of_order_ledger", current, ledger.orderBlocker);
          return { outOfOrderLedger: ledger.orderBlocker };
        }

        // Plan overshoot PRE-CHECK — read-only, runs BEFORE any write so a stale
        // draw fails the finalize with ZERO partial writes (returning an object
        // does NOT roll the tx back; only a throw would). INVARIANT: appliedCents
        // may NEVER exceed totalAmountCents — if a stale draft would overshoot
        // (the plan advanced on another statement since this draft was assembled),
        // FAIL the finalize 409 so it is re-drafted; never clamp.
        const planLines = current.lines.filter((l) => l.planId);
        const planDraws: { planId: string; nextApplied: number; totalAmountCents: number }[] = [];
        for (const line of planLines) {
          const plan = await tx.deductionPlan.findFirst({
            where: { id: line.planId!, orgId: org.orgId },
            select: { id: true, appliedCents: true, totalAmountCents: true },
          });
          if (!plan) continue; // plan cancelled/deleted since draft (SetNull) — line stands alone
          if (drawWouldOvershoot(plan, line.amountCents)) {
            return { staleDraw: true as const };
          }
          planDraws.push({
            planId: plan.id,
            nextApplied: plan.appliedCents + line.amountCents,
            totalAmountCents: plan.totalAmountCents,
          });
        }

        // Wave D escrow release / fuel chargeback: read-only staleness check first.
        const waveD = await precheckWaveDFinalize(tx, org.orgId, current);
        if ("stale" in waveD) return { staleSource: waveD.stale };

        // Stamp Trip → its active child Loads → direct Loads. Every update is
        // conditional on NULL and count-checked; any shortfall throws so all
        // earlier stamps roll back with the transaction.
        await claimSettlementSourcesTx(tx, org.orgId, id, sources);

        // statementNumber = 1 + count of this driver's Finalized/Paid statements.
        // Voided rows never count (a reversed statement is not a payout of record).
        const priorFinalized = await tx.settlement.count({
          where: {
            orgId: org.orgId,
            driverId: current.driverId,
            status: { in: ["Finalized", "Paid"] },
          },
        });
        patch.statementNumber = priorFinalized + 1;
        // payrollId = ISO year-week of periodEnd (YYYY-WW). periodEnd is stored
        // as a DateTime at end-of-day UTC; slice its UTC date to the YYYY-MM-DD
        // string payrollIdFor expects (the same date-only handling as elsewhere).
        patch.payrollId = payrollIdFor(current.periodEnd.toISOString().slice(0, 10));
        patch.codPolicySnapshot = codPolicySnapshot;
        patch.ledgerVersion = 1;
        patch.openingBalanceCents = ledger.openingBalanceCents;
        patch.closingBalanceCents = ledger.closingBalanceCents;
        patch.payoutCents = ledger.payoutCents;
        patch.version = current.version + 1;
        auditBefore.status = current.status;
        Object.assign(auditAfter, {
          status: "Finalized",
          statementNumber: patch.statementNumber,
          payrollId: patch.payrollId,
          ledgerVersion: 1,
          openingBalanceCents: patch.openingBalanceCents,
          closingBalanceCents: patch.closingBalanceCents,
          payoutCents: patch.payoutCents,
          loadCount: sources.coverageLoadIds.length,
          directLoadCount: sources.directLoadIds.length,
          tripCount: sources.tripIds.length,
          tripChildLoadCount: sources.tripChildLoadIds.length,
        });
        if (ledger.insertedBefore) {
          auditAfter.chronologyRecovery = {
            method: "balance-neutral-insertion",
            insertedBefore: settlementPeriodBlockerJson(ledger.insertedBefore),
          };
        }

        // Now COMMIT the pre-validated plan draws (no overshoot possible here).
        for (const draw of planDraws) {
          await tx.deductionPlan.update({
            where: { id: draw.planId },
            data: {
              appliedCents: draw.nextApplied,
              // Plan closes when fully applied — never draw from it again.
              ...(draw.nextApplied >= draw.totalAmountCents ? { status: "Completed" } : {}),
            },
          });
        }

        await applyWaveDFinalize(tx, org.orgId, current, waveD.ok);

        patch.status = "Finalized";
        didFinalize = true;
      }

      // --- PAY: Finalized → Paid. Record the payout. ---
      else if (current.status === "Finalized" && toStatus === "Paid") {
        patch.status = "Paid";
        if (rest.paymentMethod !== undefined) patch.paymentMethod = rest.paymentMethod;
        patch.paidDate = rest.paidDate ? parseDateDayStrict(rest.paidDate)! : new Date();
        auditBefore.status = current.status;
        auditAfter.status = "Paid";
        if (rest.paymentMethod !== undefined) {
          auditBefore.paymentMethod = auditValue(current.paymentMethod);
          auditAfter.paymentMethod = auditValue(rest.paymentMethod);
        }
        auditBefore.paidDate = auditValue(current.paidDate);
        auditAfter.paidDate = auditValue(patch.paidDate);
      }

      // --- VOID: any → Voided. Reverse + RELEASE the loads back to the pool. ---
      else if (toStatus === "Voided" && current.status !== "Voided") {
        // (current-status guard: canTransition allows same-state no-ops, but a
        // re-void must NOT re-run this branch — it would re-stamp voidedAt/
        // voidReason over the original audit record. Review finding N2.)
        const paidPayoutCents = current.ledgerVersion === 1
          ? current.payoutCents
          : totalsFor(current.lines).payableCents;
        // A Paid cash payout is append-only until the product has an explicit,
        // auditable payment-reversal record. Releasing its loads here would make
        // the same earnings payable again.
        if (current.status === "Paid" && paidPayoutCents > 0) {
          return { paidPayoutNotReversed: true as const };
        }
        if (current.ledgerVersion === 1 && (current.status === "Finalized" || current.status === "Paid")) {
          if (await hasLaterLedgerDependency(tx, current)) return { dependentLedger: true as const };
        }
        const released = await releaseSettlementSourcesTx(tx, org.orgId, id);
        // Phase S: reverse each plan-backed draw. A Finalized/Paid void must give
        // the plan its installment back so the balance is redrawn on the reissue.
        // A Draft void never advanced appliedCents, so skip it. Floor at 0 with a
        // captureError if reversal would go negative — that's a data-integrity bug
        // (double-reversal / manual DB edit), surfaced not silently swallowed.
        if (current.status === "Finalized" || current.status === "Paid") {
          const planLines = current.lines.filter((l) => l.planId);
          let reversedPlanCount = 0;
          for (const line of planLines) {
            const plan = await tx.deductionPlan.findFirst({
              where: { id: line.planId!, orgId: org.orgId },
              select: { id: true, appliedCents: true, status: true },
            });
            if (!plan) continue; // plan gone (SetNull) — nothing to reverse
            let nextApplied = plan.appliedCents - line.amountCents;
            if (nextApplied < 0) {
              captureError(
                new Error("Plan appliedCents would go negative on void"),
                { scope: "api.settlements.void.planReverse", extra: { planId: plan.id, settlementId: id, appliedCents: plan.appliedCents, drawCents: line.amountCents } }
              );
              nextApplied = 0;
            }
            await tx.deductionPlan.update({
              where: { id: plan.id },
              data: {
                appliedCents: nextApplied,
                // Reopen a Completed plan — voiding a draw means it isn't done.
                ...(plan.status === "Completed" ? { status: "Active" } : {}),
              },
            });
            reversedPlanCount += 1;
          }
          const waveDReversal = await reverseWaveDVoid(tx, org.orgId, current);
          auditAfter.reversal = {
            releasedLoadCount: released.releasedLoadCount,
            releasedTripCount: released.releasedTripCount,
            reversedPlanCount,
            ...waveDReversal,
            qboBillManualCleanupRequired: Boolean(current.qboBillId),
          };
        } else {
          auditAfter.reversal = {
            releasedLoadCount: released.releasedLoadCount,
            releasedTripCount: released.releasedTripCount,
            reversedPlanCount: 0,
            qboBillManualCleanupRequired: false,
          };
        }
        patch.status = "Voided";
        patch.voidedAt = new Date();
        patch.voidReason = voidReason;
        auditBefore.status = current.status;
        auditBefore.voidReason = auditValue(current.voidReason);
        auditAfter.status = "Voided";
        auditAfter.voidReason = voidReason;
        auditAfter.voidedAt = auditValue(patch.voidedAt);
        // P2-1: a void AFTER the Bill was pushed leaves an orphaned (still-payable)
        // Bill in QBO — the TMS must not auto-delete it (QBO may be unreachable,
        // and the accountant may have already applied payments to it). Annotate
        // loudly so the dead-letter surface (P2-4) shows exactly which Bill to
        // remove by hand; without this the void is invisible on the QBO side and
        // the driver could be double-paid.
        if (current.qboBillId) {
          patch.qboStatus = "Error";
          patch.qboLastError = `Statement voided after QBO Bill push — remove Bill ${billDocNumber(current)} (QBO Id ${current.qboBillId}) in QBO manually.`;
        }
      }

      // --- Same-state metadata-only edit (e.g. notes on a Draft). No status move. ---
      // patch already carries notes; nothing else to do.

      // patch can be EMPTY when a lost-race same-state PATCH carries no metadata
      // (e.g. the loser of a concurrent finalize) — skip the write, return the row.
      if (Object.keys(patch).length > 0) {
        await tx.settlement.updateMany({ where: { id, orgId: org.orgId }, data: patch });
      }
      const row = await tx.settlement.findFirst({
        where: { id, orgId: org.orgId },
        include: { lines: true, driver: { select: { name: true } } },
      });
      // Settlement lifecycle writes move money, consume/release loads, and can
      // advance deduction plans. Their operator receipt is part of the same
      // transaction and therefore fail-closed: the mutation cannot commit
      // without its audit row.
      await logActionCritical(
        org,
        {
          action: `settlement.${toStatus === current.status ? "update" : toStatus.toLowerCase()}`,
          entityType: "Settlement",
          entityId: id,
          changes: Object.keys(auditBefore).length > 0 || Object.keys(auditAfter).length > 0
            ? { before: auditBefore, after: auditAfter }
            : undefined,
          route: "PATCH /api/settlements",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return { row: row ? settlementResponse(row) : null, finalized: didFinalize };
    });

    if ("notFound" in result) return NextResponse.json({ error: "Settlement not found" }, { status: 404 });
    if ("illegal" in result && result.illegal)
      return NextResponse.json(
        { error: `Cannot move a settlement from ${result.illegal.from} to ${result.illegal.to}. Finalized/Paid statements are locked; void and reissue to correct.` },
        { status: 409 }
      );
    if ("staleSource" in result && result.staleSource)
      return NextResponse.json(
        { error: result.staleSource === "escrow-release" ? "This draft's escrow release no longer matches the request or the balance on the driver's escrow account. Re-draft it before finalizing." : result.staleSource === "escrow-contribution" ? "This draft's escrow contribution would take the balance past the target — another statement moved it since the draft was assembled. Re-draft it before finalizing." : "A fuel purchase on this draft was voided, unflagged or charged on another statement since the draft was assembled. Re-draft it before finalizing." },
        { status: 409 }
      );
    if ("staleDraw" in result && result.staleDraw)
      return NextResponse.json(
        { error: "This draft's deduction-plan draw is stale — the plan advanced on another statement since this draft was assembled. Re-draft it to redraw the correct installment before finalizing." },
        { status: 409 }
      );
    if ("missingVoidReason" in result && result.missingVoidReason)
      return NextResponse.json(
        { error: "Void reason is required." },
        { status: 409 }
      );
    if ("overlapping" in result && result.overlapping)
      return NextResponse.json(
        {
          error: "Another active statement overlaps this period. Void it or rebuild this Draft before finalizing.",
          code: "settlement_period_overlap",
          blocker: settlementPeriodBlockerJson(result.overlapping),
        },
        { status: 409 }
      );
    if ("earlierDraft" in result && result.earlierDraft)
      return NextResponse.json(
        {
          error: `Finalize or void the earlier Draft for ${result.earlierDraft.periodStart.toISOString().slice(0, 10)}–${result.earlierDraft.periodEnd.toISOString().slice(0, 10)} before finalizing this statement.`,
          code: "earlier_draft_blocks_finalize",
          blocker: settlementPeriodBlockerJson(result.earlierDraft),
        },
        { status: 409 }
      );
    if ("unconfirmedProposal" in result && result.unconfirmedProposal)
      return NextResponse.json(
        { error: "Confirm every claim proposal in Review lines before finalizing." },
        { status: 409 }
      );
    // Structured so the client can open the COD reconcile dialog with the real
    // per-load cash figures instead of only toasting a message.
    if ("unreconciledCod" in result && result.unreconciledCod)
      return NextResponse.json(
        {
          error: "Record the COD cash you collected from this driver before finalizing.",
          unreconciledCod: result.unreconciledCod,
        },
        { status: 409 }
      );
    if ("outOfOrderLedger" in result && result.outOfOrderLedger)
      return NextResponse.json(
        {
          error: outOfOrderLedgerMessage(result.outOfOrderLedger),
          code: "out_of_order_ledger",
          blocker: settlementPeriodBlockerJson(result.outOfOrderLedger),
        },
        { status: 409 }
      );
    if ("dependentLedger" in result && result.dependentLedger)
      return NextResponse.json(
        { error: "A later statement depends on this closing balance. Void the later statement first." },
        { status: 409 }
      );
    if ("paidPayoutNotReversed" in result && result.paidPayoutNotReversed)
      return NextResponse.json(
        { error: "A paid statement with a cash payout cannot be voided until that payment is formally reversed." },
        { status: 409 }
      );

    // Auto-email the statement PDF to the driver (Phase 1a delivery gap) — the step
    // that finally lets a finalized statement LEAVE the building. Same post-tx,
    // best-effort shape as the invoice-email hook in invoice.ts: OUTSIDE the tx
    // (network I/O), never blocks or breaks the finalize response. Fires ONLY on
    // the Draft→Finalized branch (result.finalized). C-7 at-most-once: the row lock
    // (audit #14) serializes all transitions per settlement and the state machine
    // (canTransition) allows exactly ONE Draft→Finalized move — a concurrent
    // finalize's loser blocks on the lock, re-reads status=Finalized, and the
    // finalize branch simply doesn't apply again (didFinalize stays false on that
    // metadata no-op path). So this hook fires at most once per settlement.
    // sendStatementEmail never throws (it wraps), but .catch() is belt-and-
    // suspenders so a rejection can never break the result. The email opt-out is
    // enforced server-side INSIDE sendStatementEmail (C-2).
    if (result.finalized && result.row) {
      await sendStatementEmail(org.orgId, result.row.id).catch((e) =>
        captureError(e, { scope: "api.settlements.emailAfterFinalize", extra: { orgId: org.orgId, settlementId: result.row!.id } })
      );
    }

    // P2-1: enqueue the QBO vendor-Bill push on the SAME Draft→Finalized branch,
    // OUTSIDE the tx (network I/O), fire-and-forget — never blocks or breaks the
    // finalize response. Same at-most-once argument as the email hook above: the
    // row lock (audit #14) serializes transitions per settlement and the state
    // machine allows exactly ONE Draft→Finalized move, so this fires at most once.
    // Dormant-gated (isQboConfigured) so it is a pure no-op before the org has a
    // QBO subscription; pushSettlementBillToQbo also guards internally and never
    // throws, but .catch() is belt-and-suspenders. The cron re-picks any push that
    // is missed here (qboBillId still null), so a lost enqueue is not a lost Bill.
    if (result.finalized && result.row && isQboConfigured()) {
      pushSettlementBillToQbo(org.orgId, result.row.id).catch((e) =>
        captureError(e, { scope: "api.settlements.qboBillAfterFinalize", extra: { orgId: org.orgId, settlementId: result.row!.id } })
      );
    }

    return NextResponse.json(result.row);
  } catch (error) {
    if (error instanceof SettlementProposalError || error instanceof SettlementTripSourceError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof SettlementClaimRaceError) {
      return NextResponse.json(
        { error: `${error.lostCount} ${error.grain} source(s) on this statement were already settled elsewhere. Re-preview to rebuild from the unsettled pool.` },
        { status: 409 }
      );
    }
    if (isDeadlockDetected(error)) {
      return NextResponse.json(
        { error: "Settlement sources changed concurrently. Retry from a fresh preview." },
        { status: 409 }
      );
    }
    captureError(error, { scope: "api.settlements.PATCH" });
    return NextResponse.json({ error: "Failed to update settlement" }, { status: 500 });
  }
}
