import "server-only";
import type { Prisma } from "@prisma/client";
import { toDayStringUTC } from "@/lib/date-utils";

export interface MobileLoadEditorQuery {
  id?: string;
  loadNumber?: string;
  customerQuery?: string;
}

const loadEditorSelect = {
  id: true,
  loadNumber: true,
  status: true,
  customerName: true,
  origin: true,
  destination: true,
  originAddress: true,
  destinationAddress: true,
  pickupDate: true,
  deliveryDate: true,
  promisedDeliveryDate: true,
  distanceMiles: true,
  paymentTerms: true,
  paymentMethod: true,
  collectionAmountCents: true,
  collectionPayer: true,
  collectionInstrument: true,
  specialInstructions: true,
  additionalNotes: true,
  driverId: true,
  driver: { select: { id: true, name: true } },
  financials: { select: { grossRate: true, driverPay: true } },
  assignedVehicles: {
    where: { voidedAt: null },
    orderBy: { position: "asc" },
    select: { id: true, vehicleInfo: true, rawVin: true, vehicleColor: true, vehicleType: true },
  },
} satisfies Prisma.LoadSelect;

/** Office-only projection. The route checks roles; all rows stay tenant scoped. */
export async function getMobileLoadEditor(
  tx: Prisma.TransactionClient,
  orgId: string,
  query: MobileLoadEditorQuery
) {
  const row = query.id || query.loadNumber
    ? await tx.load.findFirst({
      where: { orgId, ...(query.id ? { id: query.id } : { loadNumber: query.loadNumber }) },
      select: loadEditorSelect,
    })
    : null;
  // Never return the raw customer directory (credit, contacts, bank details).
  // Bounded search still lets a large tenant reach every customer by name.
  const customers = await tx.customer.findMany({
    where: {
      orgId,
      ...(query.customerQuery ? { name: { contains: query.customerQuery, mode: "insensitive" as const } } : {}),
    },
    select: { id: true, name: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: 50,
  });
  return {
    customers,
    load: row ? {
      ...row,
      pickupDate: row.pickupDate ? toDayStringUTC(row.pickupDate) : null,
      deliveryDate: row.deliveryDate ? toDayStringUTC(row.deliveryDate) : null,
      promisedDeliveryDate: row.promisedDeliveryDate ? toDayStringUTC(row.promisedDeliveryDate) : null,
      financials: row.financials ? {
        grossRateCents: row.financials.grossRate,
        driverPayCents: row.financials.driverPay,
      } : null,
    } : null,
  };
}
