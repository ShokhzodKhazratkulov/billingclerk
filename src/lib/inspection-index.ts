import "server-only";
import type { Prisma } from "@prisma/client";
import { withOrg } from "@/lib/with-org";
import type { InspectionStatus } from "@/lib/inspection-shared";
import type { InspectionIndexPage, InspectionIndexRow } from "@/lib/inspection-index-shared";

export interface InspectionIndexOptions {
  status?: InspectionStatus;
  driverId?: string;
  loadId?: string;
  cursor?: string;
  take: number;
  includeVoided: boolean;
}

export type InspectionIndexResult =
  | { status: "ok"; page: InspectionIndexPage }
  | { status: "invalid_cursor" };

interface InspectionRecord {
  id: string;
  status: string;
  createdAt: Date;
  pickupSignedAt: Date | null;
  deliverySignedAt: Date | null;
  load: {
    id: string;
    loadNumber: string | null;
    origin: string;
    destination: string;
    driver: { id: string; name: string } | null;
  };
  photos: Array<{ phase: string }>;
  _count: { damages: number };
}

function toRow(record: InspectionRecord): InspectionIndexRow {
  let pickupPhotos = 0;
  let deliveryPhotos = 0;
  for (const photo of record.photos) {
    if (photo.phase === "Pickup") pickupPhotos += 1;
    if (photo.phase === "Delivery") deliveryPhotos += 1;
  }
  return {
    id: record.id,
    status: record.status as InspectionStatus,
    load: {
      id: record.load.id,
      loadNumber: record.load.loadNumber,
      origin: record.load.origin,
      destination: record.load.destination,
    },
    driver: record.load.driver,
    damageCount: record._count.damages,
    photoCounts: {
      Pickup: pickupPhotos,
      Delivery: deliveryPhotos,
      total: pickupPhotos + deliveryPhotos,
    },
    createdAt: record.createdAt.toISOString(),
    pickupSignedAt: record.pickupSignedAt?.toISOString() ?? null,
    deliverySignedAt: record.deliverySignedAt?.toISOString() ?? null,
  };
}

function inspectionWhere(
  orgId: string,
  options: InspectionIndexOptions
): Prisma.LoadInspectionWhereInput {
  return {
    orgId,
    ...(options.status
      ? { status: options.status }
      : options.includeVoided
        ? {}
        : {
            // prisma-not-ok: status is NOT NULL; the default index excludes Voided.
            status: { not: "Voided" },
          }),
    ...(options.driverId ? { load: { driverId: options.driverId } } : {}),
    ...(options.loadId ? { loadId: options.loadId } : {}),
  };
}

/** Read one stable, tenant-scoped page of the fleet inspection index. */
export async function listInspections(
  orgId: string,
  options: InspectionIndexOptions
): Promise<InspectionIndexResult> {
  return withOrg(orgId, async (tx) => {
    const where = inspectionWhere(orgId, options);
    if (options.cursor) {
      // Preflight under the SAME tenant and filters. A foreign/global cursor
      // must never position a scoped Prisma query (C-6 fail-closed behavior).
      const cursorRow = await tx.loadInspection.findFirst({
        where: { ...where, id: options.cursor },
        select: { id: true },
      });
      if (!cursorRow) return { status: "invalid_cursor" };
    }

    const records = await tx.loadInspection.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: options.take + 1,
      ...(options.cursor ? { cursor: { id: options.cursor }, skip: 1 } : {}),
      select: {
        id: true,
        status: true,
        createdAt: true,
        pickupSignedAt: true,
        deliverySignedAt: true,
        load: {
          select: {
            id: true,
            loadNumber: true,
            origin: true,
            destination: true,
            driver: { select: { id: true, name: true } },
          },
        },
        photos: { select: { phase: true } },
        _count: { select: { damages: true } },
      },
    });
    const hasMore = records.length > options.take;
    const pageRecords = hasMore ? records.slice(0, options.take) : records;
    return {
      status: "ok",
      page: {
        rows: pageRecords.map(toRow),
        nextCursor: hasMore ? pageRecords.at(-1)?.id ?? null : null,
      },
    };
  });
}
