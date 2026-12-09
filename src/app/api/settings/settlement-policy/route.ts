import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400, settlementPolicySettingsSchema } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { clientIp } from "@/lib/client-ip";
import { logActionCritical } from "@/lib/audit-critical";
import {
  SETTLEMENT_ELIGIBILITY_BASIS_CONFIG_KEY,
  parseSettlementEligibilityBasis,
  type SettlementEligibilityBasis,
} from "@/lib/settlement-eligibility-basis";
import {
  COD_POLICY_CONFIG_KEY,
  parseOrgCodPolicy,
  type CodSettlementPolicy,
} from "@/lib/settlement-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function readPolicySettings(orgId: string) {
  return withOrg(orgId, async (tx) => {
    const [codConfig, basisConfig, drivers] = await Promise.all([
      tx.orgConfig.findUnique({
        where: { orgId_key: { orgId, key: COD_POLICY_CONFIG_KEY } },
        select: { value: true },
      }),
      tx.orgConfig.findUnique({
        where: { orgId_key: { orgId, key: SETTLEMENT_ELIGIBILITY_BASIS_CONFIG_KEY } },
        select: { value: true },
      }),
      tx.driver.findMany({
        where: { orgId },
        select: { id: true, name: true, codSettlementPolicy: true },
        orderBy: { name: "asc" },
      }),
    ]);
    return {
      orgPolicy: parseOrgCodPolicy(codConfig?.value),
      eligibilityBasis: parseSettlementEligibilityBasis(basisConfig?.value),
      drivers,
    };
  });
}

export async function GET() {
  const org = await requireRole(["admin"]);
  if (org instanceof NextResponse) return org;
  try {
    return NextResponse.json(await readPolicySettings(org.orgId));
  } catch (error) {
    captureError(error, { scope: "api.settings.settlementPolicy.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to load settlement policy settings." }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const org = await requireRole(["admin"]);
  if (org instanceof NextResponse) return org;
  try {
    const input = parseOr400(
      settlementPolicySettingsSchema,
      await request.json().catch(() => null)
    );
    if (input instanceof NextResponse) return input;

    const result = await withOrg(org.orgId, async (tx) => {
      const before: {
        orgPolicy?: CodSettlementPolicy;
        eligibilityBasis?: SettlementEligibilityBasis;
        driverPolicy?: CodSettlementPolicy | null;
      } = {};
      const after: {
        orgPolicy?: CodSettlementPolicy;
        eligibilityBasis?: SettlementEligibilityBasis;
        driverPolicy?: CodSettlementPolicy | null;
      } = {};

      // Global payroll-policy lock order is Driver -> Organization, matching
      // settlement creation. The driver read happens only after FOR UPDATE, so
      // concurrent A->B and B->C edits cannot audit a stale A before-image.
      if (input.driverPolicy !== undefined) {
        const driverId = input.driverId;
        if (!driverId) return { notFound: true as const };
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "Driver"
          WHERE id = ${driverId} AND "orgId" = ${org.orgId}
          FOR UPDATE
        `;
        if (locked.length !== 1) return { notFound: true as const };
        const driver = await tx.driver.findFirst({
          where: { id: driverId, orgId: org.orgId },
          select: { codSettlementPolicy: true },
        });
        if (!driver) return { notFound: true as const };
        before.driverPolicy = driver.codSettlementPolicy as CodSettlementPolicy | null;
        const updated = await tx.driver.updateMany({
          where: { id: driverId, orgId: org.orgId },
          data: { codSettlementPolicy: input.driverPolicy },
        });
        if (updated.count !== 1) return { notFound: true as const };
        after.driverPolicy = input.driverPolicy;
      }

      if (input.orgPolicy !== undefined || input.eligibilityBasis !== undefined) {
        await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${org.orgId} FOR UPDATE`;
      }

      if (input.orgPolicy !== undefined) {
        const existing = await tx.orgConfig.findUnique({
          where: { orgId_key: { orgId: org.orgId, key: COD_POLICY_CONFIG_KEY } },
          select: { value: true },
        });
        before.orgPolicy = parseOrgCodPolicy(existing?.value);
        await tx.orgConfig.upsert({
          where: { orgId_key: { orgId: org.orgId, key: COD_POLICY_CONFIG_KEY } },
          create: {
            orgId: org.orgId,
            key: COD_POLICY_CONFIG_KEY,
            value: input.orgPolicy,
            isSecret: false,
          },
          update: { value: input.orgPolicy, isSecret: false },
        });
        after.orgPolicy = input.orgPolicy;
      }

      if (input.eligibilityBasis !== undefined) {
        const existing = await tx.orgConfig.findUnique({
          where: { orgId_key: { orgId: org.orgId, key: SETTLEMENT_ELIGIBILITY_BASIS_CONFIG_KEY } },
          select: { value: true },
        });
        before.eligibilityBasis = parseSettlementEligibilityBasis(existing?.value);
        await tx.orgConfig.upsert({
          where: {
            orgId_key: {
              orgId: org.orgId,
              key: SETTLEMENT_ELIGIBILITY_BASIS_CONFIG_KEY,
            },
          },
          create: {
            orgId: org.orgId,
            key: SETTLEMENT_ELIGIBILITY_BASIS_CONFIG_KEY,
            value: input.eligibilityBasis,
            isSecret: false,
          },
          update: { value: input.eligibilityBasis, isSecret: false },
        });
        after.eligibilityBasis = input.eligibilityBasis;
      }

      await logActionCritical(
        org,
        {
          action: "settlement.policy.update",
          entityType: input.driverId ? "Driver" : "OrgConfig",
          entityId: input.driverId ?? "settlement.policy",
          changes: {
            before,
            after,
          },
          route: "PATCH /api/settings/settlement-policy",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return { ok: true as const };
    });
    if ("notFound" in result) {
      return NextResponse.json({ error: "Driver not found." }, { status: 404 });
    }
    return NextResponse.json(await readPolicySettings(org.orgId));
  } catch (error) {
    captureError(error, { scope: "api.settings.settlementPolicy.PATCH", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to save settlement policy settings." }, { status: 500 });
  }
}
