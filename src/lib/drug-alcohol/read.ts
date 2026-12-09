import "server-only";
/**
 * Readers for the drug & alcohol register (SAF-7). Called inside the route's
 * withOrg transaction; the explicit `orgId` predicate is the defense-in-depth
 * (RLS is the floor). Driver names and accident numbers are joined here so
 * the page never renders a cuid (C-63).
 *
 * driverStatuses composes THREE authorities without re-deriving any of them:
 * this register's rows, the compliance catalog's DrugTestPreEmployment and
 * ClearinghouseQuery slots (doc-current.ts + dq-status.ts, with the org's
 * resolved lead days) and the pure status fold (status.ts).
 */
import type { Prisma } from "@prisma/client";
import { parseDateDayStrict, toDayStringUTC } from "@/lib/date-utils";
import { complianceSpec } from "@/lib/compliance/catalog";
import { currentVersionByCategory } from "@/lib/compliance/doc-current";
import { dqCategoryState, type DqStateKind } from "@/lib/compliance/dq-status";
import { readComplianceSettingsTx } from "@/lib/compliance/settings";
import { resolveLeadDays } from "@/lib/compliance/settings-contract";
import { deriveDaStatus, type DaDriverStatus } from "./status";
import type { DaTestListQuery } from "./validation";
import { CLEARINGHOUSE_CATEGORY, PRE_EMPLOYMENT_FILING_CATEGORY, type DaResult, type DaTestType } from "./vocabulary";

const named = { select: { id: true, name: true } } as const;
export const DA_TEST_INCLUDE = { driver: named, accident: { select: { id: true, accidentNumber: true } } } satisfies Prisma.DrugAlcoholTestInclude;
export type DaTestRow = Prisma.DrugAlcoholTestGetPayload<{ include: typeof DA_TEST_INCLUDE }>;
export const DA_MEMBERSHIP_INCLUDE = { driver: named } satisfies Prisma.DrugAlcoholPoolMembershipInclude;
export type DaMembershipRow = Prisma.DrugAlcoholPoolMembershipGetPayload<{ include: typeof DA_MEMBERSHIP_INCLUDE }>;

function dayBound(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const parsed = parseDateDayStrict(value);
  if (!parsed) throw new Error(`drug-alcohol read: expected a validated day, got ${JSON.stringify(value)}`);
  return parsed;
}

export async function listTests(tx: Prisma.TransactionClient, orgId: string, query: DaTestListQuery): Promise<{ items: DaTestRow[]; nextCursor: string | null }> {
  const from = dayBound(query.from);
  const to = dayBound(query.to);
  const rows = await tx.drugAlcoholTest.findMany({
    where: {
      orgId,
      ...(query.includeVoided ? {} : { voidedAt: null }),
      ...(query.driverId ? { driverId: query.driverId } : {}),
      ...(query.testType ? { testType: query.testType } : {}),
      ...(query.result ? { result: query.result } : {}),
      ...(from || to ? { orderedOn: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
    },
    include: DA_TEST_INCLUDE,
    orderBy: [{ orderedOn: "desc" }, { id: "desc" }],
    take: query.take + 1,
    ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
  });
  const items = rows.slice(0, query.take);
  return { items, nextCursor: rows.length > query.take ? items[items.length - 1]!.id : null };
}

export async function readTest(tx: Prisma.TransactionClient, orgId: string, id: string): Promise<DaTestRow | null> {
  return tx.drugAlcoholTest.findFirst({ where: { id, orgId }, include: DA_TEST_INCLUDE });
}

export async function listPool(tx: Prisma.TransactionClient, orgId: string, includeRemoved: boolean): Promise<DaMembershipRow[]> {
  return tx.drugAlcoholPoolMembership.findMany({
    where: { orgId, ...(includeRemoved ? {} : { removedOn: null }) },
    include: DA_MEMBERSHIP_INCLUDE,
    orderBy: [{ removedOn: "asc" }, { enrolledOn: "desc" }],
  });
}

export interface DaDriverStatusRow extends DaDriverStatus {
  driverId: string;
  driverName: string;
  driverStatus: string;
}
export interface DaStatusSummary {
  drivers: DaDriverStatusRow[];
  counts: { cleared: number; attention: number; notCleared: number; enrolled: number; pending: number };
}

/** Every ACTIVE driver's status. Three reads for the register, one per
 *  driver for the two compliance slots (small fleets; the slots reader is
 *  the one authority for "current"). */
export async function driverStatuses(tx: Prisma.TransactionClient, orgId: string, now: Date = new Date()): Promise<DaStatusSummary> {
  const [drivers, memberships, tests, settings] = await Promise.all([
    tx.driver.findMany({ where: { orgId, status: "Active" }, select: { id: true, name: true, status: true }, orderBy: { name: "asc" } }),
    tx.drugAlcoholPoolMembership.findMany({ where: { orgId, removedOn: null }, select: { driverId: true, enrolledOn: true, consortiumName: true } }),
    tx.drugAlcoholTest.findMany({ where: { orgId, voidedAt: null }, select: { driverId: true, testType: true, result: true, orderedOn: true, resultOn: true, voidedAt: true } }),
    readComplianceSettingsTx(tx, orgId),
  ]);
  const chSpec = complianceSpec("Driver", CLEARINGHOUSE_CATEGORY);
  const chLead = chSpec ? resolveLeadDays(settings, "Driver", CLEARINGHOUSE_CATEGORY) : null;
  const byDriverMembership = new Map(memberships.map((m) => [m.driverId, m]));
  const byDriverTests = new Map<string, typeof tests>();
  for (const t of tests) byDriverTests.set(t.driverId, [...(byDriverTests.get(t.driverId) ?? []), t]);

  const rows: DaDriverStatusRow[] = [];
  for (const d of drivers) {
    const slots = await currentVersionByCategory(tx, orgId, { type: "Driver", id: d.id }, chSpec?.requiresConsent ? [PRE_EMPLOYMENT_FILING_CATEGORY, CLEARINGHOUSE_CATEGORY, chSpec.requiresConsent] : [PRE_EMPLOYMENT_FILING_CATEGORY, CLEARINGHOUSE_CATEGORY]);
    let clearinghouse: DqStateKind | null = null;
    if (chSpec && chLead !== null) {
      clearinghouse = dqCategoryState(chSpec, slots.get(CLEARINGHOUSE_CATEGORY) ?? null, chSpec.requiresConsent ? slots.get(chSpec.requiresConsent) ?? null : null, now, chLead).state;
    }
    const m = byDriverMembership.get(d.id);
    const status = deriveDaStatus({
      membership: m ? { enrolledOn: toDayStringUTC(m.enrolledOn), consortiumName: m.consortiumName } : null,
      tests: (byDriverTests.get(d.id) ?? []).map((t) => ({
        testType: t.testType as DaTestType, result: t.result as DaResult, orderedOn: toDayStringUTC(t.orderedOn),
        resultOn: t.resultOn ? toDayStringUTC(t.resultOn) : null, voidedAt: t.voidedAt ? t.voidedAt.toISOString() : null,
      })),
      preEmploymentFilingOnFile: (slots.get(PRE_EMPLOYMENT_FILING_CATEGORY) ?? null) !== null,
      clearinghouse,
    });
    rows.push({ driverId: d.id, driverName: d.name, driverStatus: d.status, ...status });
  }
  return {
    drivers: rows,
    counts: {
      cleared: rows.filter((r) => r.verdict === "cleared").length,
      attention: rows.filter((r) => r.verdict === "attention").length,
      notCleared: rows.filter((r) => r.verdict === "not-cleared").length,
      enrolled: rows.filter((r) => r.enrolled).length,
      pending: rows.reduce((n, r) => n + r.pending, 0),
    },
  };
}
