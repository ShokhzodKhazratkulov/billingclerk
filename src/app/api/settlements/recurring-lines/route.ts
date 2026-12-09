import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400, settlementRecurringWaiveSchema } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { clientIp } from "@/lib/client-ip";
import { logActionCritical } from "@/lib/audit-critical";
import { totalsFor } from "@/lib/settlement";
import { parseRecurringSourceSnapshot } from "@/lib/settlement-assembly";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Draft-only, recurring-only waiver. Stable ids + version reject stale tabs. */
export async function PATCH(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher", "accountant"]);
  if (org instanceof NextResponse) return org;
  try {
    const input = parseOr400(
      settlementRecurringWaiveSchema,
      await request.json().catch(() => null)
    );
    if (input instanceof NextResponse) return input;

    const result = await withOrg(org.orgId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Settlement" WHERE id = ${input.settlementId} AND "orgId" = ${org.orgId} FOR UPDATE`;
      const settlement = await tx.settlement.findFirst({
        where: { id: input.settlementId, orgId: org.orgId },
        select: { id: true, status: true, version: true },
      });
      if (!settlement) return { notFound: true as const };
      if (settlement.status !== "Draft") return { locked: settlement.status };
      if (settlement.version !== input.expectedVersion) return { stale: settlement.version };

      const line = await tx.settlementLine.findFirst({
        where: { id: input.lineId, settlementId: settlement.id, orgId: org.orgId },
        select: { id: true, sourceType: true, sourceSnapshot: true },
      });
      if (!line) return { notFound: true as const };
      if (line.sourceType !== "recurring" || !parseRecurringSourceSnapshot(line.sourceSnapshot)) {
        return { forbiddenLine: true as const };
      }

      await tx.settlementLine.update({
        where: { id: line.id },
        data: input.waived
          ? { waivedAt: new Date(), waivedReason: input.reason }
          : { waivedAt: null, waivedReason: null },
      });
      const nextVersion = settlement.version + 1;
      await tx.settlement.update({
        where: { id: settlement.id },
        data: { version: nextVersion },
      });
      await logActionCritical(
        org,
        {
          action: input.waived ? "settlement.recurring.waive" : "settlement.recurring.restore",
          entityType: "SettlementLine",
          entityId: line.id,
          changes: { after: { waived: input.waived, reason: input.reason } },
          route: "PATCH /api/settlements/recurring-lines",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      const updated = await tx.settlement.findFirst({
        where: { id: settlement.id, orgId: org.orgId },
        include: { lines: true, driver: { select: { name: true } } },
      });
      return updated ? { row: { ...updated, ...totalsFor(updated.lines) } } : { notFound: true as const };
    });

    if ("notFound" in result) {
      return NextResponse.json({ error: "Draft statement or recurring line not found." }, { status: 404 });
    }
    if ("locked" in result) {
      return NextResponse.json(
        { error: `This statement is ${result.locked} and immutable. Only Draft recurring lines can be waived.` },
        { status: 409 }
      );
    }
    if ("stale" in result) {
      return NextResponse.json(
        { error: "This Draft changed in another tab. Refresh before editing again.", currentVersion: result.stale },
        { status: 409 }
      );
    }
    if ("forbiddenLine" in result) {
      return NextResponse.json({ error: "Only generated recurring lines can be waived." }, { status: 403 });
    }
    return NextResponse.json(result.row);
  } catch (error) {
    captureError(error, { scope: "api.settlements.recurringLines.PATCH" });
    return NextResponse.json({ error: "Failed to update recurring waiver." }, { status: 500 });
  }
}
