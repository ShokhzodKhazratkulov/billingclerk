import { isDriverCollectionMethod, collectionStageForMethod } from "@/lib/collection-method";
import { resolveCustomerInspectionPolicy } from "@/lib/external-inspection/policy";
import type { Prisma } from "@prisma/client";
import { type NextRequest, NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import {
  ACTIVE_WORK_PAGE_SIZE,
  ACTIVE_WORK_TRIP_STATUSES,
  CLOSED_LOAD_STATUSES,
} from "@/lib/mobile/active-work";
import { requireMobileContext } from "@/lib/mobile/context";
import { vinLastSix } from "@/lib/mobile/vin-visibility";
import {
  DRIVER_WORKFLOW_STATES,
  initialWorkflowState,
  workflowView,
  type DriverWorkflowState,
} from "@/lib/mobile/workflow-contract";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUS_ORDER: Record<string, number> = {
  InTransit: 0,
  Pending: 1,
  Delivered: 2,
  Cancelled: 3,
};

const LOAD_SELECT = {
  id: true,
  loadNumber: true,
  status: true,
  origin: true,
  destination: true,
  originAddress: true,
  destinationAddress: true,
  originContact: true,
  destinationContact: true,
  // MapLibre prerequisite: server-geocoded lane endpoints. Additive,
  // nullable — see lib/geocode-load.ts.
  originLat: true,
  originLng: true,
  destLat: true,
  destLng: true,
  pickupDate: true,
  deliveryDate: true,
  promisedDeliveryDate: true,
  vehicleInfo: true,
  vehicleColor: true,
  vehicleType: true,
  vin: true,
  customerName: true,
  pickupNotes: true,
  deliveryNotes: true,
  specialInstructions: true,
  delayReason: true,
  paymentMethod: true,
  collectionAmountCents: true,
  collectionPayer: true,
  collectionInstrument: true,
  cargoInspectionPolicy: true,
  customer: { select: { cargoInspectionProviderId: true } },
  order: { select: { externalOrderId: true } },
  driver: { select: { id: true, name: true, phone: true } },
  financials: {
    select: {
      grossRate: true,
      driverPay: true,
      invoiceStatus: true,
      dueDate: true,
      paidAmountCents: true,
    },
  },
  assignedVehicles: {
    where: { voidedAt: null },
    orderBy: { position: "asc" as const },
    select: { id: true, vehicleInfo: true, rawVin: true, vehicleColor: true },
  },
  inspections: {
    // prisma-not-ok: status is NOT NULL; the filter drops no NULLs.
    where: { status: { not: "Voided" as const } },
    orderBy: { createdAt: "desc" as const },
    // NOT take: 1. The server gate walks every assigned vehicle, so a
    // client that can only see the newest inspection cannot tell which
    // vehicle still needs one — it fires the confirm command, gets a
    // correct refusal, and has nowhere to go. Returning the whole set
    // is what lets the driver be sent to the next uninspected vehicle.
    select: {
      id: true,
      status: true,
      vehicleId: true,
      pickupSignedAt: true,
      deliverySignedAt: true,
    },
  },
  driverWorkflow: {
    select: {
      state: true,
      vehicleId: true,
    },
  },
  // Every exception on the load, so the app can say WHICH car is
  // holding it — or that the LOAD itself is held — and whether dispatch
  // has released it. Without this the driver sees a refusal with no
  // subject.
  //
  // Deliberately UNFILTERED. This previously carried
  // `where: { vehicleId: { not: null } }`, which dropped every
  // load-level exception before it left the database: a driver whose
  // whole stop was blocked saw nothing at all naming why. The split now
  // happens in the serializer below, never here — filtering in the query
  // is what made the load-level rows unrecoverable downstream.
  operationsExceptions: {
    orderBy: { reportedAt: "desc" as const },
    select: {
      id: true,
      vehicleId: true,
      code: true,
      status: true,
      summary: true,
      reportedAt: true,
      waivedAt: true,
      waiveReason: true,
    },
  },
} as const satisfies Prisma.LoadSelect;

type LoadQueryResult = Prisma.LoadGetPayload<{ select: typeof LOAD_SELECT }>;

export function GET(): Promise<NextResponse>;
export function GET(request: NextRequest): Promise<NextResponse>;
export async function GET(request?: NextRequest) {
  const ctx = await requireMobileContext();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const url = request ? new URL(request.url) : null;
    const q = url?.searchParams.get("q")?.trim() || url?.searchParams.get("search")?.trim() || "";
    const limitParam = Number.parseInt(url?.searchParams.get("limit") || "", 10);
    const limit = Number.isFinite(limitParam) && limitParam > 0 && limitParam <= 500 ? limitParam : 200;

    const baseWhere: Prisma.LoadWhereInput = {
      orgId: ctx.orgId,
      ...(ctx.driverId ? { driverId: ctx.driverId } : {}),
      // Trip freight is owned by the Trip execution ledger and must not also
      // appear as actionable Direct work in the mobile load list. The set is
      // shared with /work and the workflow write refusal — three copies of it
      // is what put two unopenable rows on a driver's Today (D-2026-0908-33).
      tripLoads: {
        none: {
          removedAt: null,
          trip: { status: { in: [...ACTIVE_WORK_TRIP_STATUSES] } },
        },
      },
    };

    let rows: LoadQueryResult[];

    if (q) {
      // Enterprise Server Search: Look up loads across the entire organization database
      // by load number, VIN, vehicle description, customer, or city.
      rows = await withOrg(ctx.orgId, (tx) =>
        tx.load.findMany({
          where: {
            ...baseWhere,
            OR: [
              { id: q },
              { loadNumber: { contains: q, mode: "insensitive" } },
              { customerName: { contains: q, mode: "insensitive" } },
              { vin: { contains: q, mode: "insensitive" } },
              { assignedVehicles: { some: { rawVin: { contains: q, mode: "insensitive" } } } },
              { vehicleInfo: { contains: q, mode: "insensitive" } },
              { origin: { contains: q, mode: "insensitive" } },
              { destination: { contains: q, mode: "insensitive" } },
            ],
          },
          select: LOAD_SELECT,
          orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
          take: limit,
        })
      );
    } else {
      // Priority Segregation:
      // 1. ALL active loads are guaranteed 100% sync so ongoing work is never crowded out.
      // 2. Delivered / historical loads are fetched up to the rolling window.
      const [activeRows, deliveredRows] = await withOrg(ctx.orgId, (tx) =>
        Promise.all([
          tx.load.findMany({
            where: {
              ...baseWhere,
              // prisma-not-ok: Load.status is non-nullable; excludes terminal loads.
              status: { notIn: [...CLOSED_LOAD_STATUSES] },
            },
            select: LOAD_SELECT,
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
            take: ACTIVE_WORK_PAGE_SIZE,
          }),
          tx.load.findMany({
            where: {
              ...baseWhere,
              status: { in: [...CLOSED_LOAD_STATUSES] },
            },
            select: LOAD_SELECT,
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
            take: limit,
          }),
        ])
      );

      const seen = new Set<string>();
      rows = [];
      for (const row of [...activeRows, ...deliveredRows]) {
        if (!seen.has(row.id)) {
          seen.add(row.id);
          rows.push(row);
        }
      }
    }

    const loads = rows.map((row) => {
      const isDriver = ctx.role === "driver";
      const isCod = isDriverCollectionMethod(row.paymentMethod);
      const cargoInspectionPolicy = resolveCustomerInspectionPolicy({ storedPolicy: row.cargoInspectionPolicy, customerProviderId: row.customer?.cargoInspectionProviderId ?? null, externalReference: row.order?.externalOrderId ?? null, capableClient: true, unstarted: row.status === "Pending" && !row.driverWorkflow && row.inspections.length === 0, now: new Date() });
      const inspection = row.inspections[0] ?? null;
      const persistedState = DRIVER_WORKFLOW_STATES.includes(
        row.driverWorkflow?.state as DriverWorkflowState
      )
        ? (row.driverWorkflow?.state as DriverWorkflowState)
        : null;
      const workflow = workflowView(
        persistedState ??
          initialWorkflowState({
            loadStatus: row.status,
            pickupSignedAt: inspection?.pickupSignedAt,
          }),
        row.driverWorkflow?.vehicleId ?? null,
        cargoInspectionPolicy ? "external" : "native"
      );
      return {
        id: row.id,
        loadNumber: row.loadNumber,
        status: row.status,
        origin: row.origin,
        destination: row.destination,
        originAddress: row.originAddress,
        destinationAddress: row.destinationAddress,
        originContact: row.originContact,
        destinationContact: row.destinationContact,
        originLat: row.originLat,
        originLng: row.originLng,
        destLat: row.destLat,
        destLng: row.destLng,
        pickupDate: row.pickupDate,
        deliveryDate: row.deliveryDate,
        promisedDeliveryDate: row.promisedDeliveryDate,
        vehicleInfo: row.vehicleInfo,
        vehicleColor: row.vehicleColor,
        vehicleType: row.vehicleType,
        // Every role, drivers included: a gate pass, a bill of lading and a
        // damage claim are all argued over 17 characters. The one surface that
        // must not show the expected VIN is the capture sheet, and that is
        // enforced in the client where the sheet lives — see
        // lib/mobile/vin-visibility.ts.
        vin: row.vin,
        vinLast6: vinLastSix(row.vin),
        vehicles: row.assignedVehicles.map((vehicle) => ({
          id: vehicle.id,
          vehicleInfo: vehicle.vehicleInfo,
          vehicleColor: vehicle.vehicleColor,
          rawVin: vehicle.rawVin,
          vinLast6: vinLastSix(vehicle.rawVin),
          // Newest first from the query, so this is the current one. An
          // exception whose vehicle has since left the manifest simply matches
          // nothing here — the column carries no foreign key on purpose.
          //
          // Unchanged by widening the query: a load-level row has
          // `vehicleId === null`, which never equals a vehicle's string id, so
          // nothing is double-counted and the waiver logic in
          // `vehicle-progress.ts` keeps its exact meaning.
          exception:
            row.operationsExceptions.find(
              (exception) => exception.vehicleId === vehicle.id
            ) ?? null,
        })),
        customerName: row.customerName,
        pickupNotes: row.pickupNotes,
        deliveryNotes: row.deliveryNotes,
        specialInstructions: row.specialInstructions,
        delayReason: row.delayReason,
        driver: row.driver,
        isCod,
        paymentMethod: row.paymentMethod,
        collectionStage: collectionStageForMethod(row.paymentMethod),
        collectionPayer: row.collectionPayer ?? null,
        collectionInstrument: row.collectionInstrument ?? null,
        cargoInspectionPolicy,
        driverPayCents: row.financials?.driverPay ?? null,
        codAmountCents: isCod ? (row.collectionAmountCents ?? (row.paymentMethod === "COD" ? row.financials?.grossRate ?? null : null)) : null,
        grossRateCents: isDriver ? null : (row.financials?.grossRate ?? null),
        invoiceStatus: isDriver ? null : (row.financials?.invoiceStatus ?? null),
        dueDate: isDriver ? null : (row.financials?.dueDate ?? null),
        paidAmountCents: isDriver ? null : (row.financials?.paidAmountCents ?? null),
        // The other half of the split: exceptions with no vehicle are about the
        // load. `vehicleId` is dropped from the emitted shape because its value
        // is null by definition here, and carrying a field that is always null
        // invites a consumer to test it.
        loadExceptions: row.operationsExceptions
          .filter((exception) => exception.vehicleId === null)
          .map((exception) => ({
            id: exception.id,
            code: exception.code,
            status: exception.status,
            summary: exception.summary,
            reportedAt: exception.reportedAt,
            waivedAt: exception.waivedAt,
            waiveReason: exception.waiveReason,
          })),
        inspection,
        inspections: row.inspections,
        workflow,
      };
    });
    loads.sort((a, b) => (STATUS_ORDER[a.status] ?? 99) - (STATUS_ORDER[b.status] ?? 99));

    return NextResponse.json({ loads });
  } catch (error) {
    captureError(error, { scope: "api.mobile.loads.GET", extra: { orgId: ctx.orgId } });
    return NextResponse.json({ error: "Failed to load mobile operations" }, { status: 500 });
  }
}
