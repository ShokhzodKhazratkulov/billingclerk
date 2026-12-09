import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { logActionCritical } from "@/lib/audit-critical";
import { clientIp } from "@/lib/client-ip";
import { captureError } from "@/lib/observe";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { requireRole } from "@/lib/require-role";
import {
  collectDeliveredLoadPay,
  loadLinesFromPay,
  parsePeriod,
  totalsFor,
  type DraftLine,
  type LoadPayRow,
} from "@/lib/settlement";
import {
  SETTLEMENT_ELIGIBILITY_BASIS_CONFIG_KEY,
  parseSettlementEligibilityBasis,
  type SettlementEligibilityBasis,
} from "@/lib/settlement-eligibility-basis";
import { settlementEligibilityPeriod } from "@/lib/settlement-date-codec";
import {
  assembleConfiguredAndProposalLines,
  SettlementProposalError,
} from "@/lib/settlement-assembly";
import {
  settlementResponse,
} from "@/lib/settlement-ledger";
import {
  codPolicySummaryLabel,
  type CodSettlementPolicy,
} from "@/lib/settlement-policy";
import type { SettlementLineKind } from "@/lib/settlement-kinds";
import {
  collectTripSettlementPayTx,
  isTripPayEnabledForSettlementTx,
  settlementCoverageLoadIds,
  SettlementTripSourceError,
} from "@/lib/settlement-trip";
import { takeTripFeatureLock } from "@/lib/trips/settings";
import { parseOr400, settlementCreateSchema } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";

async function readOrgSettlementEligibilityBasis(
  tx: Prisma.TransactionClient,
  orgId: string
): Promise<SettlementEligibilityBasis> {
  const row = await tx.orgConfig.findUnique({
    where: { orgId_key: { orgId, key: SETTLEMENT_ELIGIBILITY_BASIS_CONFIG_KEY } },
    select: { value: true },
  });
  return parseSettlementEligibilityBasis(row?.value);
}

const SETTLEMENT_PREVIEW_DIGEST_VERSION = 1;

type SettlementPreviewDigestLine = {
  kind: SettlementLineKind;
  loadId: string | null;
  tripId: string | null;
  label: string;
  amountCents: number;
  planId: string | null;
  recurringDeductionId: string | null;
  sourceType: string | null;
  proposedAmountCents: number | null;
  codPolicy: string | null;
  policySource: string | null;
  overrideReason: string | null;
  sourceSnapshot: Prisma.InputJsonValue | null;
};

function normalizeDigestValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(normalizeDigestValue);
  if (!value || typeof value !== "object") return value;
  const source = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(source)
      .sort()
      .map((key) => [key, normalizeDigestValue(source[key])])
  );
}

function settlementPreviewDigest(input: {
  driverId: string;
  periodStart: Date;
  periodEnd: Date;
  eligibilityBasis: SettlementEligibilityBasis;
  lines: SettlementPreviewDigestLine[];
}): string {
  const payload = normalizeDigestValue({
    version: SETTLEMENT_PREVIEW_DIGEST_VERSION,
    driverId: input.driverId,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    eligibilityBasis: input.eligibilityBasis,
    lines: input.lines,
  });
  const json = JSON.stringify(payload);
  return `v${SETTLEMENT_PREVIEW_DIGEST_VERSION}:${createHash("sha256").update(json).digest("hex")}`;
}

function loadPaySourceSnapshot(
  row: LoadPayRow,
  eligibilityBasis: SettlementEligibilityBasis
): Prisma.InputJsonObject {
  return {
    version: 1,
    eligibilityBasis,
    basisDate: row.basisDate.toISOString(),
    basisSource: row.basisSource,
    pickupDate: row.pickupDate?.toISOString() ?? null,
    deliveryDate: row.deliveryDate?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function getSettlements(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher", "accountant"]);
  if (org instanceof NextResponse) return org;
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    const driverId = searchParams.get("driverId");

    const result = await withOrg(org.orgId, async (tx) => {
      if (id) {
        // One statement with its lines + derived totals.
        const settlement = await tx.settlement.findFirst({
          where: { id, orgId: org.orgId },
          include: { lines: true, driver: { select: { name: true } } },
        });
        if (!settlement) return null;
        return settlementResponse(settlement);
      }
      const list = await tx.settlement.findMany({
        where: { orgId: org.orgId, ...(driverId ? { driverId } : {}) },
        include: { lines: true, driver: { select: { name: true } } },
        orderBy: { periodEnd: "desc" },
      });
      return list.map(settlementResponse);
    });

    if (result === null) {
      return NextResponse.json({ error: "Settlement not found" }, { status: 404 });
    }
    return NextResponse.json(result);
  } catch (error) {
    captureError(error, { scope: "api.settlements.GET" });
    return NextResponse.json({ error: "Failed to fetch settlements" }, { status: 500 });
  }
}

export async function createSettlement(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher", "accountant"]);
  if (org instanceof NextResponse) return org;
  try {
    const data = parseOr400(settlementCreateSchema, await request.json());
    if (data instanceof NextResponse) return data;

    const period = parsePeriod(data.periodStart, data.periodEnd);
    const eligibilityPeriod = settlementEligibilityPeriod(data.periodStart, data.periodEnd);
    if (!period || !eligibilityPeriod) {
      return NextResponse.json(
        { error: "Invalid period: start must be a date <= end" },
        { status: 400 }
      );
    }
    const { start: periodStart, end: periodEnd } = period;

    const out = await withOrg(org.orgId, async (tx) => {
      // Verify the driver belongs to this org (don't settle another org's driver).
      const driver = await tx.driver.findFirst({
        where: { id: data.driverId, orgId: org.orgId },
        select: { id: true, name: true, codSettlementPolicy: true },
      });
      if (!driver) return { notFound: true as const };
      let driverPolicy = driver.codSettlementPolicy as CodSettlementPolicy | null;
      let eligibilityBasis = await readOrgSettlementEligibilityBasis(tx, org.orgId);

      // Overlap guard (skip for preview — preview never persists). Block a new
      // statement whose period overlaps an existing NON-VOIDED one for this
      // driver: existing.start <= reqEnd AND existing.end >= reqStart. The load-
      // settled filter already prevents double PAY; this is the UX guardrail that
      // stops two conflicting statements for the same window. A voided statement
      // doesn't block (its loads were released for a corrected reissue).
      if (!data.preview) {
        // Feature flag changes serialize ahead of every persisted assembly.
        // Lock order is feature advisory → Driver → Organization, matching Trip writes.
        await takeTripFeatureLock(tx, org.orgId);
        await tx.$queryRaw`SELECT id FROM "Driver" WHERE id = ${driver.id} AND "orgId" = ${org.orgId} FOR UPDATE`;
        const lockedDriver = await tx.driver.findFirst({
          where: { id: driver.id, orgId: org.orgId },
          select: { codSettlementPolicy: true },
        });
        if (!lockedDriver) return { notFound: true as const };
        driverPolicy = lockedDriver.codSettlementPolicy as CodSettlementPolicy | null;
        // Serialize the org-policy read with the settings writer. Lock order is
        // Driver → Organization in both paths to avoid deadlocks.
        await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${org.orgId} FOR UPDATE`;
        eligibilityBasis = await readOrgSettlementEligibilityBasis(tx, org.orgId);
        if (data.expectedEligibilityBasis === undefined) {
          return { missingExpectedEligibilityBasis: true as const };
        }
        if (data.expectedEligibilityBasis !== eligibilityBasis) {
          return {
            basisChanged: {
              expected: data.expectedEligibilityBasis,
              actual: eligibilityBasis,
            },
          } as const;
        }
        const overlap = await tx.settlement.findFirst({
          where: {
            orgId: org.orgId,
            driverId: driver.id,
            status: { not: "Voided" }, // prisma-not-ok: status NOT NULL — excludes only voided, no NULL drop
            periodStart: { lte: periodEnd },
            periodEnd: { gte: periodStart },
          },
          select: { id: true, periodStart: true, periodEnd: true },
        });
        if (overlap) return { overlap };
      }

      // C-2: the backend, not the page, decides whether Trip earnings exist.
      const tripPayEnabled = await isTripPayEnabledForSettlementTx(tx, org.orgId);

      // Auto-pull delivered-load pay → load lines.
      const payRows = await collectDeliveredLoadPay(
        org.orgId,
        driver.id,
        periodStart,
        periodEnd,
        tx,
        eligibilityBasis,
        tripPayEnabled,
        eligibilityPeriod
      );
      const loadLines = loadLinesFromPay(payRows);
      const fallbackCount = payRows.filter((row) => row.basisUsedFallback).length;
      const tripCollection = await collectTripSettlementPayTx({
        tx,
        orgId: org.orgId,
        driverId: driver.id,
        periodStart: eligibilityPeriod.start,
        periodEnd: eligibilityPeriod.end,
        enabled: tripPayEnabled,
      });
      // Phase S: draw plan installments + recurring charges over THIS period's
      // direct + Trip-child loads. Earnings remain one line per Trip, while
      // COD, claims, and loaded-mile deductions retain their per-load source.
      const directLoadIds = loadLines
        .map((line) => line.loadId)
        .filter((id): id is string => !!id);
      const loadIds = settlementCoverageLoadIds(directLoadIds, tripCollection.lines);
      const assembled = await assembleConfiguredAndProposalLines({
        orgId: org.orgId,
        driverId: driver.id,
        driverPolicy,
        loadIds,
        overrides: data.proposalOverrides,
        tx,
        periodEnd,
      });
      const configLines = assembled.lines;
      // Persist-shape lines carry planId + recurringDeductionId; DraftLine (for
      // totals) is the subset. Load lines + ad-hoc adjustment lines have neither
      // source link; only assembled recurring lines carry recurringDeductionId
      // (P2-3) and only plan draws carry planId (both set on configLines).
      const persistLines = [
        ...payRows.map((row) => ({
          kind: "load" as const,
          loadId: row.loadId,
          tripId: null,
          label: row.label,
          amountCents: row.driverPay,
          planId: null as string | null,
          recurringDeductionId: null as string | null,
          sourceType: "load-pay" as const,
          proposedAmountCents: row.driverPay,
          codPolicy: null,
          policySource: null,
          overrideReason: null,
          sourceSnapshot: loadPaySourceSnapshot(row, eligibilityBasis),
        })),
        ...tripCollection.lines.map((line) => ({
          kind: line.kind,
          loadId: line.loadId,
          tripId: line.tripId,
          label: line.label,
          amountCents: line.amountCents,
          planId: line.planId,
          recurringDeductionId: line.recurringDeductionId,
          sourceType: line.sourceType,
          proposedAmountCents: line.proposedAmountCents,
          codPolicy: line.codPolicy,
          policySource: line.policySource,
          overrideReason: line.overrideReason,
          sourceSnapshot: line.sourceSnapshot,
        })),
        ...configLines.map((line) => ({ ...line, tripId: null })),
        ...data.adjustments.map((adjustment) => ({
          kind: adjustment.kind,
          loadId: null,
          tripId: null,
          label: adjustment.label,
          amountCents: adjustment.amountCents,
          planId: null as string | null,
          recurringDeductionId: null as string | null,
          sourceType: "manual" as const,
          proposedAmountCents: adjustment.amountCents,
          codPolicy: null,
          policySource: null,
          overrideReason: null,
          sourceSnapshot: null,
        })),
      ];
      const lines: DraftLine[] = persistLines.map((line) => ({
        kind: line.kind,
        loadId: line.loadId,
        label: line.label,
        amountCents: line.amountCents,
      }));
      const totals = totalsFor(lines);
      const previewDigest = settlementPreviewDigest({
        driverId: driver.id,
        periodStart,
        periodEnd,
        eligibilityBasis,
        lines: persistLines,
      });

      // preview → return the computed statement WITHOUT persisting.
      if (data.preview) {
        return {
          preview: true as const,
          driver,
          periodStart,
          periodEnd,
          eligibilityBasis,
          loadCount: loadIds.length,
          directLoadCount: loadLines.length,
          tripCount: tripCollection.lines.length,
          tripsAwaitingCompensation: tripCollection.awaitingCompensation,
          fallbackCount,
          previewDigest,
          lines: persistLines,
          codPolicyLabel: codPolicySummaryLabel(
            persistLines
              .map((line) => line.codPolicy)
              .filter((policy): policy is CodSettlementPolicy => policy != null)
          ),
          ...totals,
        };
      }

      if (data.expectedPreviewDigest === undefined) {
        return { missingExpectedPreviewDigest: true as const };
      }
      if (data.expectedPreviewDigest !== previewDigest) {
        return { stalePreview: true as const };
      }

      // Persist header + lines in one go.
      const created = await tx.settlement.create({
        data: {
          orgId: org.orgId,
          driverId: driver.id,
          periodStart,
          periodEnd,
          status: "Draft",
          eligibilityBasis,
          proposalSchemaVersion: 1,
          notes: data.notes ?? null,
          lines: {
            create: persistLines.map((line) => ({
              orgId: org.orgId,
              kind: line.kind,
              loadId: line.loadId,
              tripId: line.tripId,
              label: line.label,
              amountCents: line.amountCents,
              planId: line.planId,
              recurringDeductionId: line.recurringDeductionId, // P2-3 source trace
              sourceType: line.sourceType,
              proposedAmountCents: line.proposedAmountCents,
              codPolicy: line.codPolicy,
              policySource: line.policySource,
              overrideReason: line.overrideReason,
              ...(line.sourceSnapshot != null
                ? { sourceSnapshot: line.sourceSnapshot }
                : {}),
            })),
          },
        },
        include: { lines: true, driver: { select: { name: true } } },
      });
      await logActionCritical(
        org,
        {
          action: "settlement.create",
          entityType: "Settlement",
          entityId: created.id,
          route: "POST /api/settlements",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
          changes: {
            after: {
              status: "Draft",
              driverId: driver.id,
              periodStart: periodStart.toISOString(),
              periodEnd: periodEnd.toISOString(),
              eligibilityBasis,
              loadCount: loadIds.length,
              directLoadCount: loadLines.length,
              tripCount: tripCollection.lines.length,
              fallbackCount,
            },
          },
        },
        tx
      );
      return settlementResponse(created);
    });

    if ("notFound" in out) {
      return NextResponse.json({ error: "Driver not found" }, { status: 404 });
    }
    if ("overlap" in out && out.overlap) {
      const overlap = out.overlap;
      return NextResponse.json(
        {
          error: `A statement already exists for this driver overlapping ${overlap.periodStart.toISOString().slice(0, 10)}–${overlap.periodEnd.toISOString().slice(0, 10)}. Void it first to reissue.`,
          conflictId: overlap.id,
        },
        { status: 409 }
      );
    }
    if ("missingExpectedEligibilityBasis" in out) {
      return NextResponse.json(
        { error: "Re-preview this statement before saving so the settlement date basis is locked." },
        { status: 409 }
      );
    }
    if ("basisChanged" in out && out.basisChanged) {
      return NextResponse.json(
        {
          error: "Settlement date-basis settings changed after this preview. Re-preview before saving.",
          expectedEligibilityBasis: out.basisChanged.expected,
          eligibilityBasis: out.basisChanged.actual,
        },
        { status: 409 }
      );
    }
    if ("missingExpectedPreviewDigest" in out) {
      return NextResponse.json(
        { error: "Re-preview this statement before saving so the exact settlement lines are locked." },
        { status: 409 }
      );
    }
    if ("stalePreview" in out) {
      return NextResponse.json(
        {
          error: "Settlement inputs changed after this preview. Re-preview before saving.",
          code: "stale_settlement_preview",
        },
        { status: 409 }
      );
    }
    return NextResponse.json(out);
  } catch (error) {
    if (error instanceof SettlementProposalError || error instanceof SettlementTripSourceError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    // The @@unique([orgId,driverId,periodStart,periodEnd]) is the hard backstop
    // beneath the overlap pre-check — a race that slips past it throws P2002.
    if (isUniqueViolation(error)) {
      return NextResponse.json(
        { error: "A statement for this driver and exact period already exists." },
        { status: 409 }
      );
    }
    captureError(error, { scope: "api.settlements.POST" });
    return NextResponse.json({ error: "Failed to create settlement" }, { status: 500 });
  }
}
