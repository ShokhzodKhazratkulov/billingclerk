import type { Prisma } from "@prisma/client";
import { vi } from "vitest";
import { PHOTO_ANGLES } from "@/lib/inspection-shared";
import type { MobileContext } from "@/lib/mobile/context";
import type { MobileWorkflowCommandInput } from "./workflow-server";
import { PTI_SETTING_KEYS } from "@/lib/pti-settings-contract";
import type { PtiPolicy } from "@/lib/pti-policy-contract";
import type { PtiOperationContext } from "@/lib/pti-operation-context";

export const actor: MobileContext = {
  userId: "user-1",
  email: "driver@example.com",
  orgId: "org-1",
  role: "driver",
  driverId: "driver-1",
};
export const loadId = "load-1";
export const vin = "1HGCM82633A004352";
export const now = new Date("2026-07-26T20:00:00.000Z");

export function command(
  name: MobileWorkflowCommandInput["command"],
  requestId = `request-${name}`,
  extra: Partial<MobileWorkflowCommandInput> = {}
): MobileWorkflowCommandInput {
  return {
    command: name,
    requestId,
    device: { id: "ios-device-1", platform: "ios", appVersion: "1.0.0" },
    ...extra,
  };
}

export function fakeTx(options: {
  state?: string | null;
  loadStatus?: string;
  lockFound?: boolean;
  pickupSigned?: boolean;
  deliverySigned?: boolean;
  missingAngle?: string;
  paymentMethod?: string;
  codReported?: boolean;
  external?: boolean;
  rig?: { truckId: string | null; trailerId: string | null };
  ptiPolicy?: PtiPolicy;
  ptiOperationContext?: PtiOperationContext;
  historicalOperations?: { id: string; loadId: string; ptiOperationContext: PtiOperationContext; inTransitAt: Date | null;
    load: { orderId: string; driverId: string; truckId: string | null; trailerId: string | null } }[];
  /** A SECOND assigned vehicle with no evidence of its own. The gate counts
   *  vehicles, so a one-car fixture can never prove anything about it. */
  secondVehicle?: boolean;
  waivedVehicleIds?: string[];
  tripOwner?: { id: string; tripNumber: string };
} = {}) {
  let workflow =
    options.state === null
      ? null
      : {
          id: "workflow-1",
          driverId: "driver-1",
          vehicleId: options.state && options.state !== "Assigned" ? "vehicle-1" : null,
          state: options.state ?? "Assigned",
          ptiOperationContext: (options.ptiOperationContext ?? null) as Prisma.InputJsonValue | null,
          inTransitAt: null as Date | null,
        };
  let loadStatus = options.loadStatus ?? "Pending";
  const rig = options.rig ?? { truckId: null, trailerId: null };
  const ledger = new Map<
    string,
    {
      loadId: string;
      command: string;
      stateAfter: string;
      earningsCents: number | null;
      inspectionId: string | null;
      workflow: { vehicleId: string | null };
    }
  >();
  const photos = PHOTO_ANGLES.filter((angle) => angle !== options.missingAngle).map(
    (angle) => ({ phase: "Pickup", angle })
  );
  const deliveryPhotos = PHOTO_ANGLES.filter(
    (angle) => angle !== options.missingAngle
  ).map((angle) => ({ phase: "Delivery", angle }));
  const inspection = {
    id: "inspection-1",
    vehicleId: "vehicle-1",
    pickupSignedAt: options.pickupSigned === false ? null : now,
    deliverySignedAt: options.deliverySigned === false ? null : now,
    photos: [...photos, ...deliveryPhotos],
  };

  const tx = {
    orgConfig: { findMany: vi.fn(async () => options.ptiPolicy ? [{ key: PTI_SETTING_KEYS.policy, value: JSON.stringify(options.ptiPolicy) }] : []) },
    trip: { findMany: vi.fn(async () => []) },
    tripStop: { findMany: vi.fn(async () => []) },
    truck: { findFirst: vi.fn(async () => rig.truckId ? { id: rig.truckId } : null) },
    trailer: { findFirst: vi.fn(async () => rig.trailerId ? { id: rig.trailerId } : null) },
    ptiInspection: { findFirst: vi.fn(async () => null) },
    ptiPolicyException: { findUnique: vi.fn(async () => null) },
    ptiDefect: { findFirst: vi.fn(async () => null) },
    $executeRaw: vi.fn(async () => 1),
    $queryRaw: vi.fn(async () =>
      options.lockFound === false ? [] : [{ id: loadId }]
    ),
    load: {
      findFirst: vi.fn(async () => ({
        id: loadId,
        status: loadStatus,
        driverId: "driver-1",
        ...rig,
        paymentTerms: "Net 30",
        paymentMethod: options.paymentMethod ?? "BILL",
        deliveryDate: null,
        vin,
        codCollection: options.codReported ? { id: "cod-1", driverId: "driver-1", collectionStage: options.paymentMethod === "COP" ? "Pickup" : "Delivery" } : null,
        cargoInspectionPolicy: options.external ? { mode: "external", version: 1, providerId: "central-dispatch", requiredPhases: ["Pickup", "Delivery"], externalReference: null, source: "load", resolvedAt: now.toISOString() } : null,
        financials: { dueDate: null, driverPay: 65_000 },
        driverWorkflow: workflow,
        assignedVehicles: [
          {
            id: "vehicle-1",
            rawVin: vin,
            normalizedVin: vin,
            vehicleInfo: null,
          },
          ...(options.secondVehicle
            ? [
                {
                  id: "vehicle-2",
                  rawVin: null,
                  normalizedVin: null,
                  vehicleInfo: "Second car",
                },
              ]
            : []),
        ],
        inspections: options.external ? [] : [inspection],
        // A release carries the identity it was granted for, so the fixture has
        // to carry it too — an id-only row no longer releases anything.
        operationsExceptions: (options.waivedVehicleIds ?? []).map((vehicleId) => ({
          vehicleId,
          vehicleVin: vehicleId === "vehicle-1" ? vin : null,
          vehicleLabel: vehicleId === "vehicle-2" ? "Second car" : null,
        })),
      })),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { status: string };
          data: { status: string };
        }) => {
          if (loadStatus !== where.status) return { count: 0 };
          loadStatus = data.status;
          return { count: 1 };
        }
      ),
      count: vi.fn(async () => 0),
    },
    tripLoad: {
      findFirst: vi.fn(async () => options.tripOwner
        ? { trip: options.tripOwner }
        : null),
    },
    driver: {
      findFirst: vi.fn(async () => ({ ...rig, trailerType: null,
        truck: rig.truckId ? { unitNumber: rig.truckId, status: "Active", archivedAt: null } : null,
        trailer: rig.trailerId ? { unitNumber: rig.trailerId, status: "Active", archivedAt: null, trailerType: null } : null })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    driverLocationShare: {
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    loadWorkflow: {
      findFirst: vi.fn(async () => workflow ? { ...workflow, load: { driverId: "driver-1", ...rig } } : null),
      findMany: vi.fn(async ({ where }: { where: { id?: { gt: string } } }) => [
        ...(workflow?.ptiOperationContext ? [{ ...workflow, loadId, load: { orderId: "order-1", driverId: "driver-1", ...rig } }] : []),
        ...(options.historicalOperations ?? []),
      ].filter((row) => !where.id || row.id > where.id.gt).sort((a, b) => a.id.localeCompare(b.id))),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        workflow = {
          id: "workflow-1",
          driverId: String(data.driverId),
          vehicleId: null,
          state: String(data.state),
          ptiOperationContext: null,
          inTransitAt: null,
        };
        return workflow;
      }),
      update: vi.fn(
        async ({
          data,
        }: {
          data: { state?: string; vehicleId?: string | null; ptiOperationContext?: Prisma.InputJsonValue; inTransitAt?: Date };
        }) => {
          if (!workflow) throw new Error("workflow missing");
          workflow = {
            ...workflow,
            state: data.state ?? workflow.state,
            ptiOperationContext: data.ptiOperationContext ?? workflow.ptiOperationContext,
            inTransitAt: data.inTransitAt ?? workflow.inTransitAt,
            vehicleId:
              data.vehicleId === undefined ? workflow.vehicleId : data.vehicleId,
          };
          return workflow;
        }
      ),
    },
    loadWorkflowCommand: {
      findFirst: vi.fn(
        async ({ where }: { where: { requestId: string } }) =>
          ledger.get(where.requestId) ?? null
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        ledger.set(String(data.requestId), {
          loadId: String(data.loadId),
          command: String(data.command),
          stateAfter: String(data.stateAfter),
          earningsCents:
            typeof data.earningsCents === "number" ? data.earningsCents : null,
          inspectionId:
            typeof data.inspectionId === "string" ? data.inspectionId : null,
          workflow: { vehicleId: workflow?.vehicleId ?? null },
        });
        return { id: `ledger-${ledger.size}` };
      }),
    },
    financials: {
      upsert: vi.fn(async () => ({})),
    },
    auditLog: {
      create: vi.fn(async () => ({})),
    },
  };
  return {
    tx: tx as never,
    queries: tx,
    operationContext: () => workflow?.ptiOperationContext ?? null,
    state: () => workflow?.state ?? null,
    loadStatus: () => loadStatus,
    ledger,
    inspection,
  };
}
