import "server-only";
import type { StatementVM } from "@/lib/statement";
import { readStatementForSettlement } from "@/lib/statement-read";
import { withOrg } from "@/lib/with-org";
import type { MobileSettlementStatus } from "@/lib/mobile/settlement-contract";

export type LatestDriverStatementResult =
  | {
      status: "ok";
      settlementId: string;
      settlementStatus: MobileSettlementStatus;
      statement: StatementVM;
    }
  | { status: "not_found" };

/**
 * Read the latest statement of record for one already-authorized driver.
 *
 * The caller owns authorization; this helper owns the tenant + driver query and
 * canonical statement assembly. No settlement or driver identifier comes from
 * an untrusted request parameter on the native/TMA latest-statement surfaces.
 */
export async function readLatestDriverStatement(
  orgId: string,
  driverId: string
): Promise<LatestDriverStatementResult> {
  const latest = await withOrg(orgId, (tx) =>
    tx.settlement.findFirst({
      where: {
        orgId,
        driverId,
        status: { in: ["Finalized", "Paid"] },
      },
      orderBy: [{ periodEnd: "desc" }, { createdAt: "desc" }],
      select: { id: true },
    })
  );
  if (!latest) return { status: "not_found" };

  const read = await readStatementForSettlement(orgId, latest.id);
  if (read.status !== "ok") return { status: "not_found" };
  // The lookup and canonical assembly are separate tenant-scoped reads. Check
  // the status returned by the latter so a concurrent void cannot leak a
  // statement that stopped being a record between those reads.
  if (
    read.settlementStatus !== "Finalized" &&
    read.settlementStatus !== "Paid"
  ) {
    return { status: "not_found" };
  }

  return {
    status: "ok",
    settlementId: latest.id,
    settlementStatus: read.settlementStatus,
    statement: read.vm,
  };
}
