import "server-only";
/**
 * Readers for the roadside register (ARCH-SPEC-tree2 §5.5). Called inside
 * the route's withOrg transaction; the explicit `orgId` predicate is the
 * defense-in-depth with-org.ts requires (RLS is the floor). Human
 * identifiers (driver name, unit number, trip/load number) are joined here
 * so the table never renders a cuid (C-63). Day bounds are converted from
 * "YYYY-MM-DD" ONLY here and in write.ts (F10).
 */
import type { Prisma } from "@prisma/client";
import { parseDateDayStrict } from "@/lib/date-utils";
import type { RoadsideListQuery } from "./validation";

const named = { select: { id: true, name: true } } as const;
const unit = { select: { id: true, unitNumber: true } } as const;

/** The list projection — what GET /api/safety/roadside items carry. */
export const INSPECTION_ROW_INCLUDE = {
  driver: named,
  coDriver: named,
  truck: unit,
  trailer: unit,
  _count: { select: { violations: true } },
} satisfies Prisma.RoadsideInspectionInclude;

/** The detail projection — the drawer. Archived rows ARE readable by id. */
export const INSPECTION_DETAIL_INCLUDE = {
  driver: named,
  coDriver: named,
  truck: unit,
  trailer: unit,
  trip: { select: { id: true, tripNumber: true } },
  load: { select: { id: true, loadNumber: true, customerName: true } },
  violations: { orderBy: { createdAt: "asc" } },
} satisfies Prisma.RoadsideInspectionInclude;

export type RoadsideInspectionRow = Prisma.RoadsideInspectionGetPayload<{ include: typeof INSPECTION_ROW_INCLUDE }>;
export type RoadsideInspectionDetail = Prisma.RoadsideInspectionGetPayload<{ include: typeof INSPECTION_DETAIL_INCLUDE }>;

function dayBound(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const parsed = parseDateDayStrict(value);
  if (!parsed) throw new Error(`roadside read: expected a validated YYYY-MM-DD day, got ${JSON.stringify(value)}`);
  return parsed;
}

export async function listInspections(
  tx: Prisma.TransactionClient,
  orgId: string,
  query: RoadsideListQuery
): Promise<{ items: RoadsideInspectionRow[]; nextCursor: string | null }> {
  const from = dayBound(query.from);
  const to = dayBound(query.to);
  const where: Prisma.RoadsideInspectionWhereInput = {
    orgId,
    // Selection is `archivedAt: null`, never `{ not: }` (C-1).
    ...(query.includeArchived ? {} : { archivedAt: null }),
    ...(query.status ? { status: query.status } : {}),
    ...(query.driverId ? { driverId: query.driverId } : {}),
    ...(query.truckId ? { truckId: query.truckId } : {}),
    ...(from || to ? { inspectionDate: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
  };
  const rows = await tx.roadsideInspection.findMany({
    where,
    include: INSPECTION_ROW_INCLUDE,
    orderBy: [{ inspectionDate: "desc" }, { id: "desc" }],
    take: query.take + 1,
    ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
  });
  const items = rows.slice(0, query.take);
  const nextCursor = rows.length > query.take ? items[items.length - 1]!.id : null;
  return { items, nextCursor };
}

export async function readInspection(
  tx: Prisma.TransactionClient,
  orgId: string,
  id: string
): Promise<RoadsideInspectionDetail | null> {
  return tx.roadsideInspection.findFirst({ where: { id, orgId }, include: INSPECTION_DETAIL_INCLUDE });
}

/** The report pointer only — the download route's read (never the whole
 *  detail). Archived rows are readable: the scan is retention. */
export async function readInspectionFile(
  tx: Prisma.TransactionClient,
  orgId: string,
  id: string
): Promise<{ reportFileKey: string | null; reportFilename: string | null } | null> {
  return tx.roadsideInspection.findFirst({
    where: { id, orgId },
    select: { reportFileKey: true, reportFilename: true },
  });
}
