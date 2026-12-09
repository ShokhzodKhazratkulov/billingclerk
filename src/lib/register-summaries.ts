import "server-only";
/**
 * KPI-strip readers for the register pages (Wave D; REF §8 BORROW 7 —
 * placement, never composition). Every number is ONE authority's: the same
 * status vocabulary and predicate the page's own list filters on, or an
 * existing reader (registerRows for DOT recordability, the expiring-documents
 * reader for "due", maintenanceAttentionByUnit, insuranceAttention). Nothing
 * here is summed across two readers (the drift REF 297 recorded).
 */
import type { Prisma } from "@prisma/client";
import { addDaysUTC, startOfDayUTC } from "@/lib/date-utils";
import { registerRows } from "@/lib/accidents/read";
import { insuranceAttention } from "@/lib/insurance/read";
import { maintenanceAttentionByUnit } from "@/lib/maintenance/schedules-read";

type Tx = Prisma.TransactionClient;

export interface ClaimsSummary { open: number; submitted: number; approved: number; claimedOpenCents: number; approvedCents: number; closedLast90: number }
/** Open = Open + Submitted (the two statuses a claim is still being worked in). */
export async function claimsSummary(tx: Tx, orgId: string, now: Date = new Date()): Promise<ClaimsSummary> {
  const since90 = addDaysUTC(startOfDayUTC(now), -90);
  const [open, submitted, approved, claimed, approvedSum, closed] = await Promise.all([
    tx.claim.count({ where: { orgId, status: "Open" } }),
    tx.claim.count({ where: { orgId, status: "Submitted" } }),
    tx.claim.count({ where: { orgId, status: "Approved" } }),
    tx.claim.aggregate({ where: { orgId, status: { in: ["Open", "Submitted"] } }, _sum: { claimedAmountCents: true } }),
    tx.claim.aggregate({ where: { orgId, status: "Approved" }, _sum: { approvedAmountCents: true } }),
    tx.claim.count({ where: { orgId, status: "Closed", closedAt: { gte: since90 } } }),
  ]);
  return { open, submitted, approved, claimedOpenCents: claimed._sum.claimedAmountCents ?? 0, approvedCents: approvedSum._sum.approvedAmountCents ?? 0, closedLast90: closed };
}

export interface RoadsideSummary { inspectionsLast90: number; outOfServiceLast90: number; openInspections: number; violationsLast90: number; finesLast12MonthsCents: number; cleanRateLast90: number | null }
export async function roadsideSummary(tx: Tx, orgId: string, now: Date = new Date()): Promise<RoadsideSummary> {
  const since90 = addDaysUTC(startOfDayUTC(now), -90);
  const since365 = addDaysUTC(startOfDayUTC(now), -365);
  const live = { orgId, archivedAt: null } as const;
  const [inspections, oos, open, violations, fines, clean] = await Promise.all([
    tx.roadsideInspection.count({ where: { ...live, inspectionDate: { gte: since90 } } }),
    tx.roadsideInspection.count({ where: { ...live, inspectionDate: { gte: since90 }, outOfService: true } }),
    tx.roadsideInspection.count({ where: { ...live, status: "Open" } }),
    tx.roadsideViolation.count({ where: { orgId, inspection: { archivedAt: null, inspectionDate: { gte: since90 } } } }),
    tx.roadsideInspection.aggregate({ where: { ...live, inspectionDate: { gte: since365 } }, _sum: { totalFineCents: true } }),
    tx.roadsideInspection.count({ where: { ...live, inspectionDate: { gte: since90 }, violations: { none: {} } } }),
  ]);
  return { inspectionsLast90: inspections, outOfServiceLast90: oos, openInspections: open, violationsLast90: violations, finesLast12MonthsCents: fines._sum.totalFineCents ?? 0, cleanRateLast90: inspections > 0 ? Math.round((clean / inspections) * 100) : null };
}

export interface AccidentsSummary { last12Months: number; dotRecordableLast12Months: number; injuries: number; fatalities: number; drugTestsOutstanding: number; last90: number }
export async function accidentsSummary(tx: Tx, orgId: string, now: Date = new Date()): Promise<AccidentsSummary> {
  const to = now;
  const from = addDaysUTC(startOfDayUTC(now), -365);
  const since90 = addDaysUTC(startOfDayUTC(now), -90);
  const [all, recordable, sums, outstanding, last90] = await Promise.all([
    registerRows(tx, orgId, { from, to }, false),
    registerRows(tx, orgId, { from, to }, true),
    tx.accident.aggregate({ where: { orgId, archivedAt: null, occurredOn: { gte: from } }, _sum: { injuries: true, fatalities: true } }),
    tx.accident.count({ where: { orgId, archivedAt: null, drugTestRequired: true, drugTestCompletedOn: null } }),
    tx.accident.count({ where: { orgId, archivedAt: null, occurredOn: { gte: since90 } } }),
  ]);
  return { last12Months: all.length, dotRecordableLast12Months: recordable.length, injuries: sums._sum.injuries ?? 0, fatalities: sums._sum.fatalities ?? 0, drugTestsOutstanding: outstanding, last90 };
}

export interface ComplianceSummaryTx { maintenanceOverdue: number; maintenanceDueSoon: number; insuranceExpired: number; insuranceExpiringSoon: number; activeDrivers: number; activeUnits: number }
/** The in-transaction half; the route adds docs due/expired from the expiring reader (its own withOrg). */
export async function complianceSummaryTx(tx: Tx, orgId: string, now: Date = new Date()): Promise<ComplianceSummaryTx> {
  const [maintenance, insurance, activeDrivers, trucks, trailers] = await Promise.all([
    maintenanceAttentionByUnit(tx, orgId, now),
    insuranceAttention(tx, orgId, now),
    tx.driver.count({ where: { orgId, status: "Active" } }),
    tx.truck.count({ where: { orgId, archivedAt: null } }),
    tx.trailer.count({ where: { orgId, archivedAt: null } }),
  ]);
  const m = Object.values(maintenance);
  return {
    maintenanceOverdue: m.reduce((n, x) => n + x.overdue, 0),
    maintenanceDueSoon: m.reduce((n, x) => n + x.dueSoon, 0),
    insuranceExpired: insurance.items.filter((p) => p.status.state === "expired").length,
    insuranceExpiringSoon: insurance.items.filter((p) => p.status.state === "expiring-soon").length,
    activeDrivers,
    activeUnits: trucks + trailers,
  };
}
