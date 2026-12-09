import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400, settlementProposalLineUpdateSchema } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { clientIp } from "@/lib/client-ip";
import { logActionCritical } from "@/lib/audit-critical";
import { totalsFor } from "@/lib/settlement";
import {
  parseClaimSourceSnapshot,
  parseCodSourceSnapshot,
} from "@/lib/settlement-assembly";
import { codCollectedCeilingCents, codProposalCents, isCodSettlementPolicy } from "@/lib/settlement-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Stable-ID Draft proposal edit. Dispatchers may confirm COD/claim facts, but
 * this endpoint cannot create arbitrary money or touch plan/recurring/manual
 * lines. The row lock + expectedVersion reject stale-tab overwrites.
 */
export async function PATCH(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher", "accountant"]);
  if (org instanceof NextResponse) return org;

  try {
    const input = parseOr400(
      settlementProposalLineUpdateSchema,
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
      if (settlement.version !== input.expectedVersion) {
        return { stale: settlement.version };
      }

      const line = await tx.settlementLine.findFirst({
        where: { id: input.lineId, settlementId: settlement.id, orgId: org.orgId },
      });
      if (!line) return { lineNotFound: true as const };
      if (line.sourceType !== "claim" && line.sourceType !== "cod") {
        return { forbiddenLine: true as const };
      }
      let appliedAmountCents: number | null = null;
      let appliedCodPolicy: string | null = line.codPolicy;

      if (input.action === "remove") {
        if (line.sourceType !== "claim") return { cannotRemoveCod: true as const };
        appliedAmountCents = 0;
        await tx.settlementLine.update({
          where: { id: line.id },
          data: { amountCents: 0, overrideReason: input.reason },
        });
      } else if (line.sourceType === "claim") {
        const snapshot = parseClaimSourceSnapshot(line.sourceSnapshot);
        if (!snapshot) return { staleSource: true as const };
        const amount = input.amountCents ?? line.amountCents;
        if (amount > snapshot.claimCents) return { exceedsSource: snapshot.claimCents };
        appliedAmountCents = amount;
        await tx.settlementLine.update({
          where: { id: line.id },
          data: { amountCents: amount, overrideReason: input.reason },
        });
      } else {
        const snapshot = parseCodSourceSnapshot(line.sourceSnapshot);
        if (!snapshot || !isCodSettlementPolicy(line.codPolicy)) {
          return { staleSource: true as const };
        }
        const policy = input.codPolicy ?? line.codPolicy;
        if (snapshot.allocationStatus === "unavailable" && policy !== "off") {
          return { allocationRequired: true as const };
        }
        const defaultAmount = input.codPolicy ? codProposalCents(policy, snapshot) : line.amountCents;
        const amount = input.amountCents ?? defaultAmount;
        // Ceiling is the cash the driver actually collected, NOT the policy
        // amount: the owner records what came back, and policy only prefills
        // (codCollectedCeilingCents). Recovering more than the customer ever
        // paid stays impossible.
        const ceiling = codCollectedCeilingCents(snapshot);
        if (amount > ceiling) {
          return { exceedsSource: ceiling };
        }
        appliedAmountCents = amount;
        appliedCodPolicy = policy;
        await tx.settlementLine.update({
          where: { id: line.id },
          data: {
            amountCents: amount,
            codPolicy: policy,
            policySource: input.codPolicy ? "line" : line.policySource,
            overrideReason: input.reason,
          },
        });
      }

      const nextVersion = settlement.version + 1;
      await tx.settlement.update({
        where: { id: settlement.id },
        data: { version: nextVersion },
      });
      await logActionCritical(
        org,
        {
          action: input.action === "remove" ? "settlement.proposal.remove" : "settlement.proposal.adjust",
          entityType: "SettlementLine",
          entityId: line.id,
          changes: {
            after: {
              sourceType: line.sourceType,
              amountCents: appliedAmountCents,
              removed: input.action === "remove",
              codPolicy: appliedCodPolicy,
              reason: input.reason,
            },
          },
          route: "PATCH /api/settlements/lines",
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

    if ("notFound" in result || "lineNotFound" in result) {
      return NextResponse.json({ error: "Draft statement or proposal line not found." }, { status: 404 });
    }
    if ("locked" in result) {
      return NextResponse.json(
        { error: `This statement is ${result.locked} and immutable. Only Draft proposals can be edited.` },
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
      return NextResponse.json({ error: "Only generated COD and claim proposals can be edited here." }, { status: 403 });
    }
    if ("cannotRemoveCod" in result) {
      return NextResponse.json({ error: "COD proposals must be set to $0 with a reason, not removed." }, { status: 400 });
    }
    if ("staleSource" in result) {
      return NextResponse.json({ error: "This proposal is missing its source snapshot. Rebuild the Draft." }, { status: 409 });
    }
    if ("exceedsSource" in result) {
      return NextResponse.json({ error: "The applied amount exceeds the recorded source amount." }, { status: 400 });
    }
    if ("allocationRequired" in result) {
      return NextResponse.json(
        { error: "Confirm the P6 per-load allocation before enabling COD recovery." },
        { status: 409 }
      );
    }
    return NextResponse.json(result.row);
  } catch (error) {
    captureError(error, { scope: "api.settlements.lines.PATCH" });
    return NextResponse.json({ error: "Failed to update settlement proposal." }, { status: 500 });
  }
}
