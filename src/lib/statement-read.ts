/**
 * Shared org-scoped statement read (Phase 1a delivery gap). The web statement
 * route (/api/settlements/statement) and the auto-email path (statement-email.ts)
 * both need the SAME assembled StatementVM for one settlement — so the DB read +
 * buildStatementViewModel assembly live here ONCE, and both callers import it.
 * (Thin routes, logic in lib: the route was doing this whole read inline; it's
 * lifted here so the two surfaces can never drift on what "the statement for this
 * settlement" is. Mirrors invoice-read.ts, the 1a-3 shared-read template.)
 *
 * SERVER-ONLY: pulls in db/with-org (RLS). A client bundle must never import it
 * (defect class C-8) — statement.ts stays the client-safe VM/type module.
 * Settlement/SettlementLine/Load/DeductionPlan/RecurringDeduction are all
 * RLS-governed → every read runs inside ONE withOrg(orgId) tx.
 */
import "server-only";
import { withOrg } from "@/lib/with-org";
import {
  buildStatementViewModel,
  ytdTotals,
  type StatementVM,
  type BuildStatementInput,
  type StatementLoadInput,
  type StatementDeductionInput,
  type StatementRecurringInput,
  type StatementCodInput,
  type YtdStatement,
} from "@/lib/statement";
import { computePayable, type DraftLine } from "@/lib/settlement";
import { isEarningKind, type SettlementLineKind } from "@/lib/settlement-kinds";
import { operationalMoney, type MoneyBearingLoad } from "@/lib/load-money";

/**
 * Display-only full-gross read for statement documents. operationalMoney
 * THROWS on a Confirmed comp with null money (C-5) — correct for aggregation
 * paths, but a finalized statement is immutable payroll history whose
 * driver-share lines are frozen and correct: a later-corrupted live comp row
 * must not make the document un-renderable (500 on download / skip on email).
 * Report the corruption loudly, render the driver-share fallback.
 */
function fullGrossForDisplay(load: MoneyBearingLoad, scope: string): number | null {
  try {
    return operationalMoney(load)?.gross ?? null;
  } catch (error) {
    captureError(error, { scope, extra: { loadId: load.id ?? null } });
    return null;
  }
}
import { isStatementDeliverableStatus } from "@/lib/statement-delivery";
import { captureError } from "@/lib/observe";
import { getDocumentUrl, isOrgNamespacedKey } from "@/lib/storage";
import {
  COD_POLICY_LABELS,
  codPolicySummaryLabel,
  isCodSettlementPolicy,
  type CodSettlementPolicy,
} from "@/lib/settlement-policy";
import {
  parseCodSourceSnapshot,
  parsePlanSourceSnapshot,
  parseRecurringSourceSnapshot,
} from "@/lib/settlement-assembly";
import { sortSettlementResponseLines } from "@/lib/settlement-ledger";
import {
  frozenTripGrossCents,
  readStatementTripInputsTx,
} from "@/lib/statement-trip-read";

/** Discriminated result so callers distinguish "no such settlement in this org"
 *  (404 / skip) from a built VM. Mirrors invoice-read.ts's InvoiceReadResult.
 *  driverEmail is the auto-email recipient — the web route ignores it and renders
 *  vm only. NO provenance field: unlike Customer.email (OCR-seedable, gated in
 *  invoice-email.ts), Driver.email is hand-entered only (owner-created in the web
 *  app; no OCR/parse path writes it), so there is no "parsed" email to reject. */
export type StatementReadResult =
  | { status: "ok"; vm: StatementVM; driverId: string; driverEmail: string | null; settlementStatus: string }
  | { status: "not_found" };

/** Only statements of record may leave the app. Drafts are not final, and a
 * voided statement has been reversed, so neither may be emailed/downloaded. */
export function isStatementDeliverable(status: string): boolean {
  return isStatementDeliverableStatus(status);
}

/**
 * Read + assemble the statement VM for one settlement within an org. Returns the
 * VM plus the driver's email (the auto-email recipient). All arithmetic is
 * deferred to buildStatementViewModel + computePayable so the on-screen statement,
 * the emailed PDF, and the persisted payable can never disagree.
 */
export async function readStatementForSettlement(
  orgId: string,
  settlementId: string
): Promise<StatementReadResult> {
  const out = await withOrg(orgId, async (tx) => {
    const settlement = await tx.settlement.findFirst({
      where: { id: settlementId, orgId },
      include: {
        lines: true,
        driver: {
          select: {
            name: true,
            address: true,
            type: true,
            truck: { select: { unitNumber: true } },
            marginPercent: true,
            // email is NOT read by the web route; the auto-email path needs it as
            // the recipient. Hand-entered only (no OCR provenance to gate).
            email: true,
          },
        },
      },
    });
    if (!settlement) return null;

    // Company block: existing Phase-7 Organization branding. logoKey never
    // enters the client-safe VM; it is validated for this org, then exchanged
    // for a short-lived/public read URL that both document renderers understand.
    const org_ = await tx.organization.findFirst({
      where: { id: orgId },
      select: {
        name: true,
        address: true,
        phone: true,
        usDot: true,
        mcNumber: true,
        logoKey: true,
      },
    });
    let logoUrl: string | null = null;
    if (isOrgNamespacedKey(org_?.logoKey, orgId, "org-branding")) {
      try {
        logoUrl = await getDocumentUrl(org_!.logoKey!, 900);
      } catch (error) {
        // Branding is decorative. A storage outage must not make a finalized
        // payroll artifact unreadable; render the company text without a logo.
        captureError(error, { scope: "statement-read.logo", extra: { orgId } });
      }
    }

    // Direct-load rows — each "load" line joins to its Load for route/dates/miles;
    // the line's amountCents is the driver's immutable share for that Load.
    // Use the immutable line snapshot, not incidental relation order, so the
    // emailed/downloaded artifact matches the on-screen oldest→newest preview.
    const orderedLines = sortSettlementResponseLines(settlement.lines);
    const loadLines = orderedLines.filter((l) => l.kind === "load" && l.loadId);
    const tripLines = orderedLines.filter((line) => line.kind === "trip" && line.tripId);
    const loadIds = loadLines.map((l) => l.loadId!);
    const loads =
      loadIds.length > 0
        ? await tx.load.findMany({
            where: { id: { in: loadIds }, orgId },
            select: {
              id: true,
              loadNumber: true,
              origin: true,
              destination: true,
              pickupDate: true,
              deliveryDate: true,
              distanceMiles: true,
              paymentMethod: true,
              // Full-gross money for the trips table (canonical P6 grain).
              financials: { select: { grossRate: true, driverPay: true, netProfit: true } },
              compensation: {
                select: {
                  allocationStatus: true,
                  allocatedGrossCents: true,
                  driverPayCents: true,
                  netProfitCents: true,
                },
              },
            },
          })
        : [];
    const loadById = new Map(loads.map((l) => [l.id, l]));
    // Drafts show the current active assignment. Finalized/Paid statements are
    // historical documents: P6 corrections preserve prior rows by voiding them,
    // so do NOT filter voidedAt for those statuses. The SettlementLine amount
    // remains the immutable money snapshot regardless of Vehicle presentation.
    const includeVoidedVehicles = settlement.status === "Finalized" || settlement.status === "Paid";
    const vehicles =
      loadIds.length > 0
        ? await tx.vehicle.findMany({
            where: {
              orgId,
              assignedLoadId: { in: loadIds },
              ...(includeVoidedVehicles ? {} : { voidedAt: null }),
            },
            select: {
              assignedLoadId: true,
              position: true,
              vehicleInfo: true,
              rawVin: true,
              vehicleLotNumber: true,
            },
            orderBy: [{ assignedLoadId: "asc" }, { position: "asc" }, { createdAt: "asc" }],
          })
        : [];
    const vehiclesByLoad = new Map<string, typeof vehicles>();
    for (const vehicle of vehicles) {
      if (!vehicle.assignedLoadId) continue;
      const existing = vehiclesByLoad.get(vehicle.assignedLoadId) ?? [];
      existing.push(vehicle);
      vehiclesByLoad.set(vehicle.assignedLoadId, existing);
    }
    const tripLoads: StatementLoadInput[] = loadLines.map((line) => {
      const load = loadById.get(line.loadId!);
      return {
        loadId: line.loadId!,
        loadNumber: load?.loadNumber ?? null,
        origin: load?.origin ?? "—",
        destination: load?.destination ?? "—",
        pickupDate: load?.pickupDate ? load.pickupDate.toISOString() : null,
        deliveryDate: load?.deliveryDate ? load.deliveryDate.toISOString() : null,
        distanceMiles: load?.distanceMiles ?? null,
        // FULL load gross (canonical grain). A finalized statement's load is
        // edit-guarded (settled-load-edit guard), so this read is as-of-stable.
        // Fallback to the line amount when the Load row is gone or its live
        // money is corrupt — the document stays renderable and the
        // driver-share column is still exact.
        grossCents: (load ? fullGrossForDisplay(load, "statement-read.trip-gross") : null) ?? line.amountCents,
        netCents: line.amountCents,
        vehicles: (vehiclesByLoad.get(line.loadId!) ?? []).map((vehicle) => ({
          position: vehicle.position,
          vehicleInfo: vehicle.vehicleInfo,
          rawVin: vehicle.rawVin,
          vehicleLotNumber: vehicle.vehicleLotNumber,
        })),
      };
    });
    const statementTripRows = await readStatementTripInputsTx(tx, orgId, tripLines);

    // Split the non-load lines into plan-backed / recurring / other deductions.
    // Plan lines carry planId → deductions with total+remaining from the plan.
    // Recurring lines match an active RecurringDeduction description for this
    // driver (no line flag exists; label match is the only signal). Everything
    // else (manual adjustments, advances) is a plain deduction row.
    const recurringConfigs = await tx.recurringDeduction.findMany({
      where: { orgId, driverId: settlement.driverId },
      select: {
        id: true,
        description: true,
        category: true,
        flatCents: true,
        perMileCents: true,
      },
    });
    const recurringById = new Map(recurringConfigs.map((r) => [r.id, r]));
    const recurringByLabel = new Map(recurringConfigs.map((r) => [r.description, r]));
    const loadedMiles = tripLoads.reduce((sum, load) => sum + (load.distanceMiles ?? 0), 0);

    const planIds = settlement.lines.map((l) => l.planId).filter((p): p is string => !!p);
    const plans =
      planIds.length > 0
        ? await tx.deductionPlan.findMany({
            where: { id: { in: planIds }, orgId },
            select: {
              id: true,
              totalAmountCents: true,
              appliedCents: true,
              installments: true,
            },
          })
        : [];
    const planById = new Map(plans.map((p) => [p.id, p]));

    const deductions: StatementDeductionInput[] = [];
    const recurring: StatementRecurringInput[] = [];
    const codCollected: StatementCodInput[] = [];
    // Earning lines that are neither a load nor a trip (Wave D escrow release)
    // — collected so the statement's own payable includes them.
    const otherEarnings = orderedLines
      .filter((line) => isEarningKind(line.kind) && line.kind !== "load" && line.kind !== "trip")
      .map((line) => ({ kind: line.kind as SettlementLineKind, label: line.label, amountCents: line.amountCents, sourceType: line.sourceType }));
    for (const line of settlement.lines) {
      // This loop collects WITHHOLDINGS only. Skip every earning kind — an
      // earning line reaching the deduction collectors below would be rendered
      // to the driver as money taken off their statement.
      if (isEarningKind(line.kind)) continue;
      if (line.kind === "cod-collected" && line.loadId) {
        const load = loadById.get(line.loadId);
        const frozen = parseCodSourceSnapshot(line.sourceSnapshot);
        const useFrozen = settlement.status === "Finalized" || settlement.status === "Paid";
        const policy = isCodSettlementPolicy(line.codPolicy) ? line.codPolicy : "off";
        codCollected.push({
          loadId: line.loadId,
          loadNumber: useFrozen && frozen ? frozen.loadNumber : load?.loadNumber ?? null,
          deliveryDate: useFrozen && frozen
            ? frozen.deliveryDate
            : load?.deliveryDate?.toISOString() ?? null,
          paymentMethod: useFrozen && frozen ? frozen.paymentMethod : load?.paymentMethod ?? "COD",
          amountCents: line.amountCents,
          proposedAmountCents: line.proposedAmountCents ?? line.amountCents,
          policy,
          policyLabel: COD_POLICY_LABELS[policy],
        });
        continue;
      }
      if (line.planId) {
        const plan = planById.get(line.planId);
        const frozen = parsePlanSourceSnapshot(line.sourceSnapshot);
        deductions.push({
          label: line.label,
          thisStatementCents: line.amountCents,
          proposedAmountCents: line.proposedAmountCents,
          kind: "deduction",
          sourceType: "plan",
          date: line.createdAt.toISOString(),
          ...(frozen
            ? {
                plan: {
                  totalAmountCents: frozen.totalAmountCents,
                  appliedCents: frozen.totalAmountCents - frozen.remainingAfterCents,
                  installments: frozen.installments,
                },
              }
            : plan
            ? {
                plan: {
                  totalAmountCents: plan.totalAmountCents,
                  appliedCents: plan.appliedCents,
                  installments: plan.installments,
                },
              }
            : {}),
        });
      } else if (
        line.kind === "deduction" &&
        (line.sourceType === "recurring" || line.recurringDeductionId != null || recurringByLabel.has(line.label))
      ) {
        // The explicit FK is authoritative. Label matching remains only for
        // pre-FK historical rows so this render-only PR does not lose them.
        const config = line.recurringDeductionId
          ? recurringById.get(line.recurringDeductionId)
          : recurringByLabel.get(line.label);
        const frozen = parseRecurringSourceSnapshot(line.sourceSnapshot);
        recurring.push({
          label: line.label,
          amountCents: line.amountCents,
          category: frozen?.category ?? config?.category ?? null,
          flatCents: frozen?.flatCents ?? config?.flatCents ?? line.amountCents,
          perMileCents: frozen?.perMileCents ?? config?.perMileCents ?? 0,
          loadedMiles: frozen?.loadedMiles ?? loadedMiles,
          waived: line.waivedAt != null,
          waivedReason: line.waivedReason,
        });
      } else {
        deductions.push({
          label: line.label,
          thisStatementCents: line.amountCents,
          proposedAmountCents: line.proposedAmountCents,
          kind: line.kind === "advance" ? "advance" : "deduction",
          sourceType: line.sourceType === "claim" ? "claim" : line.sourceType === "manual" ? "manual" : null,
          date: line.createdAt.toISOString(),
        });
      }
    }

    // YTD across the driver's Finalized+Paid statements in periodEnd's UTC year.
    // Payout/net derive from each statement's OWN lines (computePayable) —
    // never a stored denormalized total; gross joins the loads (below).
    const year = settlement.periodEnd.getUTCFullYear();
    const priorStatements = await tx.settlement.findMany({
      where: {
        orgId,
        driverId: settlement.driverId,
        status: { in: ["Finalized", "Paid"] },
      },
      include: { lines: true },
    });
    // YTD Gross must mean the same thing as the trips-table Gross column: the
    // FULL broker gross (canonical grain), not the driver share — one document,
    // one meaning of "gross". Same fallback: a load line whose Load is gone or
    // corrupt contributes its frozen driver-share amount.
    const ytdLoadIds = priorStatements.flatMap((s) =>
      s.lines.filter((l) => l.kind === "load" && l.loadId).map((l) => l.loadId!)
    );
    const ytdLoads = ytdLoadIds.length > 0
      ? await tx.load.findMany({
          where: { id: { in: ytdLoadIds }, orgId },
          select: {
            id: true,
            financials: { select: { grossRate: true, driverPay: true, netProfit: true } },
            compensation: {
              select: {
                allocationStatus: true,
                allocatedGrossCents: true,
                driverPayCents: true,
                netProfitCents: true,
              },
            },
          },
        })
      : [];
    const ytdGrossByLoad = new Map(
      ytdLoads.map((l) => [l.id, fullGrossForDisplay(l, "statement-read.ytd-gross")])
    );
    const ytdInput: YtdStatement[] = priorStatements.map((s) => {
      const typed: Pick<DraftLine, "kind" | "amountCents" | "waived">[] = s.lines.map((l) => ({
        kind: l.kind as DraftLine["kind"],
        amountCents: l.amountCents,
        waived: l.waivedAt != null,
      }));
      const netPayCents = computePayable(typed);
      // YTD gross spans every earning kind. Direct Loads use canonical full
      // gross; Trips use the immutable grossBasisCents in their source snapshot.
      // Never substitute driver pay for Trip gross.
      const fullGrossCents = s.lines
        .filter((l) => isEarningKind(l.kind))
        .reduce((sum, line) => {
          if (line.kind === "trip") return sum + frozenTripGrossCents(line);
          // An earning that is neither a load nor a trip (an escrow release) is
          // the driver's own money coming back, not broker gross (review #4).
          if (line.kind !== "load") return sum;
          return sum + ((line.loadId ? ytdGrossByLoad.get(line.loadId) : null) ?? line.amountCents);
        }, 0);
      return {
        periodEnd: s.periodEnd.toISOString().slice(0, 10),
        status: s.status,
        grossCents: fullGrossCents,
        payoutCents: s.ledgerVersion === 1 ? s.payoutCents : Math.max(0, netPayCents),
        netPayCents,
      };
    });
    const ytd = ytdTotals(ytdInput, year);

    const snapshot = settlement.codPolicySnapshot;
    const snapshotLabel = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)
      && typeof (snapshot as Record<string, unknown>).appliedLabel === "string"
      ? (snapshot as Record<string, unknown>).appliedLabel as string
      : null;
    const codPolicyLabel = snapshotLabel ?? codPolicySummaryLabel(
      codCollected.map((line) => line.policy as CodSettlementPolicy)
    );

    const input: BuildStatementInput = {
      driver: {
        name: settlement.driver.name,
        address: settlement.driver.address,
        type: settlement.driver.type,
        marginPercent: settlement.driver.marginPercent,
        unitNumber: settlement.driver.truck?.unitNumber ?? null,
      },
      company: {
        name: org_?.name ?? "—",
        address: org_?.address ?? null,
        phone: org_?.phone ?? null,
        usDot: org_?.usDot ?? null,
        mcNumber: org_?.mcNumber ?? null,
        logoUrl,
      },
      statementNumber: settlement.statementNumber,
      payrollId: settlement.payrollId,
      periodStart: settlement.periodStart.toISOString().slice(0, 10),
      periodEnd: settlement.periodEnd.toISOString().slice(0, 10),
      loads: tripLoads,
      tripRows: statementTripRows,
      deductions,
      recurring,
      codCollected,
      otherEarnings,
      codPolicyLabel,
      ledger: settlement.ledgerVersion === 1
        ? {
            openingBalanceCents: settlement.openingBalanceCents,
            closingBalanceCents: settlement.closingBalanceCents,
            payoutCents: settlement.payoutCents,
          }
        : null,
      ytd,
    };

    return {
      vm: buildStatementViewModel(input),
      driverId: settlement.driverId,
      driverEmail: settlement.driver.email ?? null,
      settlementStatus: settlement.status,
    };
  });

  if (out === null) return { status: "not_found" };
  return {
    status: "ok",
    vm: out.vm,
    driverId: out.driverId,
    driverEmail: out.driverEmail,
    settlementStatus: out.settlementStatus,
  };
}
