/** Complete, fail-closed operator audit for PUT /api/loads. */
import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";

type LoadWithFinancials = Prisma.LoadGetPayload<{ include: { financials: true } }>;

const LOAD_FIELDS = [
  "status", "customerName", "origin", "destination", "originAddress",
  "destinationAddress", "pickupDate", "deliveryDate", "promisedDeliveryDate",
  "loadNumber", "driverId", "driverAssigned", "carrierName", "carrierMC",
  "carrierContact", "paymentTerms", "paymentMethod", "vehicleInfo", "vin",
  "vehicleCount", "vehicleType", "vehicleColor", "vehicleWeight",
  "vehicleDimensions", "vehicleLotNumber", "specialInstructions",
  "additionalNotes", "pickupNotes", "deliveryNotes", "distanceMiles",
  "milesSource", "claimCents", "truckId", "trailerId", "boardPosition", "delayReason", "delayedAt",
] as const satisfies readonly (keyof LoadWithFinancials)[];

const FINANCIAL_FIELDS = [
  "grossRate", "driverPay", "netProfit", "paidAmountCents", "invoiceStatus",
  "dueDate", "paidDate", "invoicedAt", "sentAt", "paymentReference",
] as const;

type FinancialAuditSide = Pick<
  NonNullable<LoadWithFinancials["financials"]>,
  (typeof FINANCIAL_FIELDS)[number]
>;
type LoadAuditSide = Pick<
  LoadWithFinancials,
  (typeof LOAD_FIELDS)[number]
> & { financials: FinancialAuditSide | null };

function comparable(value: unknown): unknown {
  return value instanceof Date ? value.toISOString() : value;
}

function addChanged(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  key: string,
  previous: unknown,
  next: unknown
) {
  const oldValue = comparable(previous);
  const newValue = comparable(next);
  if (JSON.stringify(oldValue) === JSON.stringify(newValue)) return;
  before[key] = oldValue ?? null;
  after[key] = newValue ?? null;
}

export function loadUpdateAuditChanges(input: {
  currentLoad: LoadAuditSide;
  updated: LoadAuditSide;
  boardPositions?: unknown;
  expectedBoardState?: unknown;
}): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const key of LOAD_FIELDS) {
    addChanged(before, after, key, input.currentLoad[key], input.updated[key]);
  }
  for (const key of FINANCIAL_FIELDS) {
    addChanged(
      before,
      after,
      key,
      input.currentLoad.financials?.[key] ?? null,
      input.updated.financials?.[key] ?? null
    );
  }
  if (input.boardPositions) {
    before.boardPositions = input.expectedBoardState ?? null;
    after.boardPositions = input.boardPositions;
  }
  return { before, after };
}

export async function auditLoadUpdateTx(
  tx: Prisma.TransactionClient,
  org: Parameters<typeof logActionCritical>[0],
  input: {
    loadId: string;
    currentLoad: LoadAuditSide;
    updated: LoadAuditSide;
    boardPositions: unknown;
    expectedBoardState: unknown;
    route: string;
    ip: string | undefined;
    userAgent: string | undefined;
  }
): Promise<void> {
  await logActionCritical(org, {
    action: "load.update",
    entityType: "Load",
    entityId: input.loadId,
    changes: loadUpdateAuditChanges(input),
    route: input.route,
    ip: input.ip,
    userAgent: input.userAgent,
  }, tx);
}
