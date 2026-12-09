import "server-only";
import { withOrg } from "@/lib/with-org";
import { dayNumberUTC } from "@/lib/date-utils";

export interface NavBadgeCounts {
  unassigned: number;
  overdue: number;
}

/**
 * Computes live operational nav badge counts for an organization.
 *
 * Performance Contract:
 * - Runs 2 indexed aggregate queries inside a single `withOrg` transaction.
 * - `unassigned`: uses `@@index([orgId, status, createdAt])` and `@@index([orgId, driverId])`.
 * - `overdue`: uses `@@index([orgId, invoiceStatus, dueDate])` on Financials.
 * - Defect C-1 Guard: `paymentMethod` is nullable on Load, so we use explicit OR
 *   rather than `{ not: "COD" }` (which would drop NULL rows in SQL).
 * - Date Authority: Uses `dayNumberUTC` from date-utils to guarantee exact alignment
 *   with `loadsInAgingBucket(..., "overdue")`.
 */
export async function getNavBadgeCounts(
  orgId: string,
  now: Date = new Date()
): Promise<NavBadgeCounts> {
  return withOrg(orgId, async (tx) => {
    // 1. Unassigned: active loads with no driver assigned (to-do list).
    const unassigned = await tx.load.count({
      where: {
        orgId,
        driverId: null,
        status: { in: ["Pending", "InTransit"] },
      },
    });

    // 2. Overdue: open invoices past due by > 30 calendar days.
    // diff = dayNumberUTC(now) - dayNumberUTC(dueDate) > 30 <=> dayNumberUTC(dueDate) <= dayNumberUTC(now) - 31
    // Timestamps strictly before startOfDay(nowDayNumber - 30) satisfy this inequality.
    const nowDayNumber = dayNumberUTC(now);
    const overdueCutoff = new Date((nowDayNumber - 30) * 86_400_000);

    const overdue = await tx.financials.count({
      where: {
        orgId,
        invoiceStatus: { not: "Paid" }, // prisma-not-ok: invoiceStatus is NOT NULL (schema default Pending)
        dueDate: { lt: overdueCutoff },
        load: {
          status: { not: "Cancelled" }, // prisma-not-ok: Load.status is NOT NULL (schema default Pending)
          paymentMethod: { notIn: ["COP", "COD"] }, // prisma-not-ok: paymentMethod is NOT NULL (schema default BILL)
        },
      },
    });

    return { unassigned, overdue };
  });
}
