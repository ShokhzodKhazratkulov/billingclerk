import "server-only";

import type { McpCashInputs } from "@/lib/mcp/cash-position";
import type { McpReadContext } from "@/lib/mcp/read-context";

/** One reviewed read shape shared by cash position and the morning brief. */
export async function readMcpCashInputs(
  context: McpReadContext
): Promise<McpCashInputs> {
  const { db, orgId } = context;
  const [loadRows, codCollections, settlements, trips] = await Promise.all([
    db.load.findMany({
      where: { orgId },
      select: {
        id: true,
        orderId: true,
        status: true,
        driverId: true,
        pickupDate: true,
        deliveryDate: true,
        paymentMethod: true,
        settledOnSettlementId: true,
        tripLoads: {
          where: { removedAt: null },
          take: 1,
          select: { tripId: true },
        },
        financials: {
          select: {
            id: true,
            invoiceNumber: true,
            invoicedAt: true,
            invoiceVoidedAt: true,
            paidAmountCents: true,
            writeOffCents: true,
            grossRate: true,
            invoiceAccessorialCents: true,
            driverPay: true,
            netProfit: true,
            invoiceStatus: true,
            dueDate: true,
            paidDate: true,
          },
        },
        compensation: {
          select: {
            allocatedGrossCents: true,
            driverPayCents: true,
            netProfitCents: true,
            allocationStatus: true,
          },
        },
        order: {
          select: {
            financials: {
              select: {
                invoiceStatus: true,
                invoiceAccessorialCents: true,
                dueDate: true,
                paidDate: true,
              },
            },
          },
        },
      },
    }),
    db.codCollection.findMany({
      where: { orgId },
      select: { loadId: true, amountCents: true },
    }),
    db.settlement.findMany({
      where: { orgId, status: "Finalized" },
      select: {
        status: true,
        ledgerVersion: true,
        payoutCents: true,
        lines: {
          select: { kind: true, amountCents: true, waivedAt: true },
        },
      },
    }),
    db.trip.findMany({
      where: {
        orgId,
        status: "Completed",
        settledOnSettlementId: null,
      },
      select: {
        id: true,
        status: true,
        settledOnSettlementId: true,
        compensations: {
          where: { status: "Confirmed" },
          orderBy: { confirmedAt: "desc" },
          take: 2,
          select: { driverPayCents: true },
        },
      },
    }),
  ]);
  const loads = loadRows.map(({ tripLoads, ...load }) => ({
    ...load,
    tripId: tripLoads[0]?.tripId ?? null,
  }));
  return { loads, codCollections, settlements, trips };
}
