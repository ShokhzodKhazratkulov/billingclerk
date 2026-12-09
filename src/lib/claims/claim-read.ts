import "server-only";
import type { Prisma } from "@prisma/client";
import { withOrg } from "@/lib/with-org";
import { readInspectionDocument } from "@/lib/inspection-read";
import type { InspectionVM } from "@/lib/inspection-shared";
import type { ClaimsQuery } from "./claim-validation";
import type { ClaimCostRow, ClaimDetail, ClaimDetailResponse, ClaimLinkRow, ClaimListPage, ClaimListRow } from "./claim-dto";
import { netClaimCostCents, shapeClaimLoadSummary, type ClaimLoadSummary } from "./claim-view";

/**
 * Org-scoped claim reads (spec §4.1/§5.7). SERVER-ONLY (C-8).
 *
 * `listClaims` builds ONE `where` (R-6): the `?vehicleId=` filter is an OR
 * over `Claim.vehicleId` and `ClaimDamageLink.vehicleId`, never a second
 * query, so a future filter cannot be added to one shape and not the other.
 *
 * `claimLoadSummary` is the read-time aggregate that REPLACES a derived
 * `Load.claimCents` (D-1). NOT `$queryRaw` (R1-F6): `count(*)`/`sum(int)`
 * come back as PostgreSQL bigint → JS BigInt → `NextResponse.json` throws
 * "Do not know how to serialize a BigInt". Prisma's aggregate API returns
 * `number`, and `_sum` is null for an all-null set — exactly the C-5
 * semantics wanted (`claim-load-summary.db.test.ts` JSON-serializes the real
 * route response so a BigInt can never reach production).
 */
type Tx = Prisma.TransactionClient;

function iso(d: Date | null | undefined): string | null {
  return d ? d.toISOString() : null;
}

function listWhere(orgId: string, query: ClaimsQuery): Prisma.ClaimWhereInput {
  const and: Prisma.ClaimWhereInput[] = [];
  if (query.vehicleId) {
    and.push({ OR: [{ vehicleId: query.vehicleId }, { damageLinks: { some: { vehicleId: query.vehicleId } } }] });
  }
  if (query.q) {
    and.push({
      OR: [
        { claimNumber: { contains: query.q, mode: "insensitive" } },
        { vehicle: { rawVin: { contains: query.q, mode: "insensitive" } } },
      ],
    });
  }
  return {
    orgId,
    ...(query.status ? { status: query.status } : {}),
    ...(query.claimType ? { claimType: query.claimType } : {}),
    ...(query.loadId ? { loadId: query.loadId } : {}),
    ...(query.driverId ? { driverId: query.driverId } : {}),
    ...(query.customerId ? { customerId: query.customerId } : {}),
    ...(query.accidentId ? { accidentId: query.accidentId } : {}),
    ...(and.length > 0 ? { AND: and } : {}),
  };
}

const LIST_SELECT = {
  id: true,
  claimNumber: true,
  claimType: true,
  status: true,
  reportedDate: true,
  incidentDate: true,
  claimedAmountCents: true,
  approvedAmountCents: true,
  version: true,
  createdAt: true,
  load: { select: { id: true, loadNumber: true } },
  vehicle: { select: { id: true, rawVin: true, vehicleInfo: true } },
  customer: { select: { id: true, name: true } },
  accident: { select: { id: true, accidentNumber: true } },
} satisfies Prisma.ClaimSelect;

export type ListClaimsResult = { status: "ok"; page: ClaimListPage } | { status: "invalid_cursor" };

export async function listClaims(tx: Tx, orgId: string, query: ClaimsQuery): Promise<ListClaimsResult> {
  const where = listWhere(orgId, query);
  if (query.cursor) {
    // Preflight under the SAME tenant and filters (C-6 fail-closed).
    const cursorRow = await tx.claim.findFirst({ where: { ...where, id: query.cursor }, select: { id: true } });
    if (!cursorRow) return { status: "invalid_cursor" };
  }
  const records = await tx.claim.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: query.limit + 1,
    ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    select: LIST_SELECT,
  });
  const hasMore = records.length > query.limit;
  const page = hasMore ? records.slice(0, query.limit) : records;
  const items: ClaimListRow[] = page.map((r) => ({
    id: r.id,
    claimNumber: r.claimNumber,
    claimType: r.claimType,
    status: r.status,
    reportedDate: r.reportedDate.toISOString(),
    incidentDate: iso(r.incidentDate),
    claimedAmountCents: r.claimedAmountCents,
    approvedAmountCents: r.approvedAmountCents,
    version: r.version,
    createdAt: r.createdAt.toISOString(),
    load: r.load,
    vehicle: r.vehicle,
    customer: r.customer,
    accident: r.accident,
  }));
  const result: ClaimListPage = { items, nextCursor: hasMore ? (page.at(-1)?.id ?? null) : null };
  if (query.loadId) result.loadSummary = await claimLoadSummary(tx, orgId, query.loadId);
  return { status: "ok", page: result };
}

/** §5.7 — never written anywhere; `approvedCents` is null when nothing is adjudicated. */
export async function claimLoadSummary(tx: Tx, orgId: string, loadId: string): Promise<ClaimLoadSummary> {
  const agg = await tx.claim.aggregate({
    where: { orgId, loadId, voidedAt: null }, // LIVE = not voided (C-1: positive null-equality form)
    _count: true,
    _sum: { claimedAmountCents: true, approvedAmountCents: true },
  });
  // C-1 note: `{ not: null }` on a nullable column DROPS the NULL rows — the
  // trap ONLY when you wanted them. Here we want exactly the NON-null rows
  // (the adjudicated ones), so the form is correct and deliberate.
  const adjudicatedCount = await tx.claim.count({
    where: { orgId, loadId, voidedAt: null, approvedAmountCents: { not: null } }, // prisma-not-ok: want non-null rows
  });
  return shapeClaimLoadSummary({
    liveCount: agg._count,
    adjudicatedCount,
    claimedSum: agg._sum.claimedAmountCents,
    approvedSum: agg._sum.approvedAmountCents,
  });
}

const DETAIL_SELECT = {
  id: true,
  claimNumber: true,
  claimType: true,
  status: true,
  incidentDate: true,
  reportedDate: true,
  description: true,
  orderId: true,
  loadId: true,
  vehicleId: true,
  inspectionId: true,
  driverId: true,
  truckId: true,
  trailerId: true,
  customerId: true,
  accidentId: true,
  claimedAmountCents: true,
  approvedAmountCents: true,
  reserveAmountCents: true,
  deductibleCents: true,
  insurerName: true,
  policyNumber: true,
  insurerClaimNumber: true,
  adjusterName: true,
  adjusterPhone: true,
  adjusterEmail: true,
  submittedAt: true,
  adjudicatedAt: true,
  closedAt: true,
  voidedAt: true,
  voidReason: true,
  version: true,
  recordedByEmail: true,
  createdAt: true,
  updatedAt: true,
  order: { select: { id: true, externalOrderId: true } },
  load: { select: { id: true, loadNumber: true, origin: true, destination: true } },
  vehicle: { select: { id: true, rawVin: true, vehicleInfo: true, vehicleType: true } },
  inspection: { select: { id: true, status: true, pickupSignedAt: true, deliverySignedAt: true } },
  driver: { select: { id: true, name: true } },
  truck: { select: { id: true, unitNumber: true } },
  trailer: { select: { id: true, unitNumber: true } },
  customer: { select: { id: true, name: true } },
  accident: { select: { id: true, accidentNumber: true } },
} satisfies Prisma.ClaimSelect;

export interface ClaimRead {
  claim: ClaimDetail;
  links: ClaimLinkRow[];
  costs: ClaimCostRow[];
  netCostCents: number;
}

/** Claim + links + costs within the caller's tx. Links project the C-30
 *  SNAPSHOT (`phase`, `damageCodeSnapshot`) as the filed-on fact and carry the
 *  live mark beside it so drift is visible, never silently restated. */
export async function readClaim(tx: Tx, orgId: string, id: string): Promise<ClaimRead | null> {
  const c = await tx.claim.findFirst({ where: { id, orgId }, select: DETAIL_SELECT });
  if (!c) return null;
  const [linkRows, costRows] = await Promise.all([
    tx.claimDamageLink.findMany({
      where: { orgId, claimId: id },
      orderBy: { createdAt: "asc" },
      include: { damage: { select: { id: true, code: true, phase: true, area: true, view: true, x: true, y: true } } },
    }),
    tx.claimCost.findMany({ where: { orgId, claimId: id }, orderBy: { createdAt: "asc" } }),
  ]);
  const claim: ClaimDetail = {
    ...c,
    incidentDate: iso(c.incidentDate),
    reportedDate: c.reportedDate.toISOString(),
    submittedAt: iso(c.submittedAt),
    adjudicatedAt: iso(c.adjudicatedAt),
    closedAt: iso(c.closedAt),
    voidedAt: iso(c.voidedAt),
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
    inspection: c.inspection
      ? {
          id: c.inspection.id,
          status: c.inspection.status,
          pickupSignedAt: iso(c.inspection.pickupSignedAt),
          deliverySignedAt: iso(c.inspection.deliverySignedAt),
        }
      : null,
  };
  const links: ClaimLinkRow[] = linkRows.map((l) => ({
    id: l.id,
    damageId: l.damageId,
    vehicleId: l.vehicleId,
    phase: l.phase,
    damageCodeSnapshot: l.damageCodeSnapshot,
    estimateCents: l.estimateCents,
    repairVendor: l.repairVendor,
    hasRepairInvoice: Boolean(l.repairInvoiceFileKey),
    createdAt: l.createdAt.toISOString(),
    damage: l.damage
      ? { id: l.damage.id, code: l.damage.code, phase: l.damage.phase, area: l.damage.area, view: l.damage.view, x: l.damage.x, y: l.damage.y }
      : null,
  }));
  const costs: ClaimCostRow[] = costRows.map((k) => ({
    id: k.id,
    category: k.category,
    direction: k.direction,
    amountCents: k.amountCents,
    description: k.description,
    vendor: k.vendor,
    incurredOn: iso(k.incurredOn),
    voidedAt: iso(k.voidedAt),
    voidReason: k.voidReason,
    recordedByEmail: k.recordedByEmail,
    createdAt: k.createdAt.toISOString(),
  }));
  return { claim, links, costs, netCostCents: netClaimCostCents(costRows) };
}

/** The GET /api/claims/[id] shape: the tx read plus the BOL VM assembled by
 *  readInspectionDocument (its own withOrg; ids and booleans only). */
export async function readClaimWithEvidence(orgId: string, id: string): Promise<ClaimDetailResponse | null> {
  const read = await withOrg(orgId, (tx) => readClaim(tx, orgId, id));
  if (!read) return null;
  let evidence: InspectionVM | null = null;
  if (read.claim.inspectionId) {
    const doc = await readInspectionDocument(orgId, read.claim.inspectionId);
    evidence = doc.status === "ok" ? doc.vm : null;
  }
  return { ...read, evidence };
}
