/**
 * eBOL v1 (Phase 1b) — org-scoped BOL document read. The document route
 * (/api/inspections/document) and the print page's VM both come from HERE, the
 * one assembly point (invoice-read.ts / statement-read.ts shared-read pattern).
 *
 * SERVER-ONLY: pulls in db/with-org (RLS). A client bundle must never import
 * it (defect class C-8) — inspection-shared.ts stays the client-safe VM/type
 * module.
 *
 * IDOR discipline (audit #1): the VM carries photo/damage IDS and signature
 * PRESENCE BOOLEANS only. Storage keys (photo fileKey, signature keys) never
 * leave the server — images are fetched by id through org-scoped serve routes
 * that re-check isOrgNamespacedKey(…, "inspections").
 */
import "server-only";
import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import {
  conditionsToArray,
  type FrameViewValue,
  type InspectionPhase,
  type InspectionVM,
} from "@/lib/inspection-shared";

/** Discriminated result: not_found = no such inspection in this org;
 *  not_ready = it exists but no phase is signed yet (Draft) or it is Voided —
 *  the C-2 guessable-URL guard: a BOL document renders ONLY for
 *  status ∈ {PickupSigned, Completed} (route answers 404 for the rest). */
export type InspectionReadResult =
  | { status: "ok"; vm: InspectionVM }
  | { status: "not_found" }
  | { status: "not_ready" };

function iso(d: Date | null | undefined): string | null {
  return d ? d.toISOString() : null;
}

function asPhase(value: string): InspectionPhase {
  return value === "Delivery" ? "Delivery" : "Pickup";
}

/** Read + assemble the printable BOL VM for one inspection within an org. */
export async function readInspectionDocument(
  orgId: string,
  inspectionId: string
): Promise<InspectionReadResult> {
  // LoadInspection/Photo/Damage/Load are RLS-governed → one withOrg read.
  const row = await withOrg(orgId, (tx) =>
    tx.loadInspection.findFirst({
      where: { id: inspectionId, orgId },
      include: {
        photos: {
          orderBy: { createdAt: "asc" },
          select: { id: true, caption: true, phase: true, angle: true, damageId: true },
        },
        damages: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            phase: true,
            code: true,
            area: true,
            note: true,
            view: true,
            x: true,
            y: true,
            anchorPhotoId: true,
          },
        },
        load: { include: { driver: { select: { name: true, phone: true } } } },
        vehicle: true,
      },
    })
  );
  if (!row) return { status: "not_found" };
  if (row.status !== "PickupSigned" && row.status !== "Completed") {
    return { status: "not_ready" };
  }

  // Carrier header (bootstrap-exempt: Organization is keyed by its own id) —
  // same source fields the invoice header reads (invoice-read.ts).
  const orgRow = await prisma.organization.findUnique({
    where: { id: orgId },
    select: { name: true, address: true, phone: true, usDot: true },
  });

  const load = row.load;
  const vm: InspectionVM = {
    id: row.id,
    status: row.status,
    company: {
      name: orgRow?.name ?? "—",
      address: orgRow?.address ?? null,
      phone: orgRow?.phone ?? null,
      usDot: orgRow?.usDot ?? null,
    },
    load: {
      loadNumber: load.loadNumber,
      origin: load.origin,
      destination: load.destination,
      vehicleInfo: row.vehicle?.vehicleInfo ?? load.vehicleInfo,
      vehicleColor: row.vehicle?.vehicleColor ?? load.vehicleColor,
      vehicleType: row.vehicle?.vehicleType ?? load.vehicleType,
      vin: row.vehicle?.rawVin ?? load.vin,
      driverName: load.driver?.name ?? null,
      driverPhone: load.driver?.phone ?? null,
    },
    pickup: {
      odometer: row.pickupOdometer,
      conditions: conditionsToArray(row.pickupConditions),
      comments: row.pickupComments,
      consignorName: row.consignorName,
      consignorPhone: row.consignorPhone,
      lat: row.pickupLat,
      lng: row.pickupLng,
      locationAt: iso(row.pickupLocationAt),
      locationAccuracyM: row.pickupLocationAccuracyM,
      conditionNoDamageAt: iso(row.pickupConditionNoDamageAt),
      signedAt: iso(row.pickupSignedAt),
    },
    delivery: {
      odometer: row.deliveryOdometer,
      conditions: conditionsToArray(row.deliveryConditions),
      exception: row.consigneeException,
      consigneeName: row.consigneeName,
      consigneePhone: row.consigneePhone,
      keysCount: row.keysCount,
      remotesCount: row.remotesCount,
      headrestsCount: row.headrestsCount,
      lat: row.deliveryLat,
      lng: row.deliveryLng,
      locationAt: iso(row.deliveryLocationAt),
      locationAccuracyM: row.deliveryLocationAccuracyM,
      conditionNoDamageAt: iso(row.deliveryConditionNoDamageAt),
      signedAt: iso(row.deliverySignedAt),
    },
    photos: row.photos.map((p) => ({
      id: p.id,
      caption: p.caption,
      phase: asPhase(p.phase),
      angle: p.angle,
      damageId: p.damageId,
    })),
    damages: row.damages.map((d) => ({
      id: d.id,
      phase: asPhase(d.phase),
      code: d.code,
      area: d.area,
      note: d.note,
      view: (d.view as FrameViewValue | null) ?? null,
      x: d.x,
      y: d.y,
      anchorPhotoId: d.anchorPhotoId,
    })),
    signatures: {
      consignor: Boolean(row.consignorSignatureKey),
      pickupDriver: Boolean(row.pickupDriverSignatureKey),
      consignee: Boolean(row.consigneeSignatureKey),
    },
    createdAt: row.createdAt.toISOString(),
  };
  return { status: "ok", vm };
}
