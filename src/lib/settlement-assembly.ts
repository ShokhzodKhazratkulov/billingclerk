import "server-only";

import type { Prisma } from "@prisma/client";
import { assembleEscrowLines } from "./settlement-escrow";
import { assembleFuelChargebackLines } from "./settlement-fuel-chargeback";
import { recurringChargeCents, nextDrawCents } from "./statement";
import { installmentLabel } from "./settlement";
import {
  COD_POLICY_CONFIG_KEY,
  codPolicySummaryLabel,
  codCollectedCeilingCents,
  codProposalCents,
  isCodSettlementPolicy,
  parseOrgCodPolicy,
  resolveCodPolicy,
  type CodPolicySource,
  type CodSettlementPolicy,
} from "./settlement-policy";

export type SettlementSourceType =
  | "load-pay"
  | "trip-pay"
  | "claim"
  | "cod"
  | "plan"
  | "recurring"
  | "manual"
  | "escrow-contribution"
  | "escrow-release"
  | "fuel-chargeback";

export interface SettlementProposalOverride {
  loadId: string;
  sourceType: "claim" | "cod";
  action: "adjust" | "remove";
  amountCents?: number;
  codPolicy?: CodSettlementPolicy;
  reason: string;
}

export interface CodSourceSnapshot {
  version: 1;
  allocationStatus: "confirmed" | "unavailable";
  orderId: string | null;
  loadNumber: string | null;
  deliveryDate: string | null;
  paymentMethod: "COD";
  collectionAmountCents?: number | null;
  allocatedGrossCents: number;
  driverPayCents: number;
  companyShareCents: number;
  orgPolicyAtDraft: CodSettlementPolicy;
  driverPolicyAtDraft: CodSettlementPolicy | null;
}

export interface ClaimSourceSnapshot {
  version: 1;
  loadNumber: string | null;
  claimCents: number;
}

export interface PlanSourceSnapshot {
  version: 1;
  totalAmountCents: number;
  installments: number;
  appliedBeforeCents: number;
  remainingAfterCents: number;
}

export interface RecurringSourceSnapshot {
  version: 1;
  category: string | null;
  flatCents: number;
  perMileCents: number;
  loadedMiles: number;
}

export interface AssembledSettlementLine {
  /** "escrow-release" is the ONE earning kind assembled here (Wave D ACC-8);
   *  its sign is declared in settlement-kinds.ts, never inferred from this union. */
  kind: "deduction" | "cod-collected" | "escrow-release";
  loadId: string | null;
  label: string;
  amountCents: number;
  planId: string | null;
  recurringDeductionId: string | null;
  sourceType: SettlementSourceType;
  proposedAmountCents: number;
  codPolicy: CodSettlementPolicy | null;
  policySource: CodPolicySource | null;
  overrideReason: string | null;
  sourceSnapshot: Prisma.InputJsonValue | null;
}

export class SettlementProposalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettlementProposalError";
  }
}

interface CodLineForFinalize {
  id: string;
  kind: string;
  loadId: string | null;
  codPolicy: string | null;
  policySource: string | null;
  proposedAmountCents: number | null;
  amountCents: number;
  sourceType: string | null;
  overrideReason: string | null;
  sourceSnapshot: unknown;
}

/** Revalidates proposal coverage and freezes policy provenance under the finalize lock. */
export async function buildCodPolicySnapshotForFinalize(input: {
  tx: Prisma.TransactionClient;
  orgId: string;
  proposalSchemaVersion: number | null;
  lines: readonly CodLineForFinalize[];
  /** Direct earning loads UNION active child loads of Trip earnings. */
  loadIds: readonly string[];
}): Promise<Prisma.InputJsonValue> {
  if (input.proposalSchemaVersion !== 1) {
    throw new SettlementProposalError(
      "This Draft predates COD/claim proposal review. Rebuild it before finalizing."
    );
  }
  const loadIds = [...new Set(input.loadIds)];
  const loads = loadIds.length === 0 ? [] : await input.tx.load.findMany({
    where: { id: { in: loadIds }, orgId: input.orgId },
    select: {
      id: true,
      orderId: true,
      loadNumber: true,
      deliveryDate: true,
      paymentMethod: true,
      collectionAmountCents: true,
      claimCents: true,
      compensation: {
        select: {
          allocationStatus: true,
          allocatedGrossCents: true,
          driverPayCents: true,
          netProfitCents: true,
        },
      },
    },
  });
  if (loads.length !== loadIds.length) {
    throw new SettlementProposalError("A statement load changed or disappeared. Rebuild the Draft.");
  }
  const proposalLines = input.lines.filter(
    (line) => line.sourceType === "cod" || line.sourceType === "claim"
  );
  for (const load of loads) {
    const cod = proposalLines.filter((line) => line.sourceType === "cod" && line.loadId === load.id);
    const claims = proposalLines.filter((line) => line.sourceType === "claim" && line.loadId === load.id);
    if ((load.paymentMethod === "COD" ? cod.length !== 1 : cod.length !== 0) ||
        (load.claimCents > 0 ? claims.length !== 1 : claims.length !== 0)) {
      throw new SettlementProposalError("COD/claim proposal coverage changed. Rebuild the Draft.");
    }
    if (cod.length === 1) {
      const snapshot = parseCodSourceSnapshot(cod[0].sourceSnapshot);
      const compensation = load.compensation;
      // Identity pin = orderId + loadNumber only. deliveryDate is deliberately
      // NOT compared: date corrections after Draft assembly are routine ops
      // (repairs, verify-cron heals) and never move money — the cents
      // comparison below still hard-fails any real allocation change.
      if (!snapshot || (snapshot.collectionAmountCents ?? null) !== (load.collectionAmountCents ?? null) || snapshot.orderId !== load.orderId || snapshot.loadNumber !== load.loadNumber) {
        throw new SettlementProposalError("A COD source changed after Draft assembly. Rebuild the Draft.");
      }
      if (snapshot.allocationStatus === "unavailable") {
        if (compensation?.allocationStatus === "Confirmed" || cod[0].codPolicy !== "off" || cod[0].amountCents !== 0) {
          throw new SettlementProposalError("A COD allocation changed after Draft assembly. Rebuild the Draft.");
        }
      } else if (!compensation || compensation.allocationStatus !== "Confirmed" ||
          snapshot.allocatedGrossCents !== compensation.allocatedGrossCents ||
          snapshot.driverPayCents !== compensation.driverPayCents ||
          snapshot.companyShareCents !== compensation.netProfitCents ||
          !isCodSettlementPolicy(cod[0].codPolicy) ||
          // Ceiling, not policy: an owner-recorded collected amount legitimately
          // exceeds the policy prefill (see codCollectedCeilingCents). Still
          // pinned to the snapshot's gross, so a moved allocation fails here.
          cod[0].amountCents > codCollectedCeilingCents(snapshot)) {
        throw new SettlementProposalError("A COD source or policy amount changed after Draft assembly. Rebuild the Draft.");
      }
    }
    if (claims.length === 1) {
      const snapshot = parseClaimSourceSnapshot(claims[0].sourceSnapshot);
      if (!snapshot || snapshot.claimCents !== load.claimCents || snapshot.loadNumber !== load.loadNumber) {
        throw new SettlementProposalError("A claim source changed after Draft assembly. Rebuild the Draft.");
      }
    }
  }
  const expectedProposalCount = loads.reduce(
    (count, load) => count + (load.paymentMethod === "COD" ? 1 : 0) + (load.claimCents > 0 ? 1 : 0),
    0
  );
  if (proposalLines.length !== expectedProposalCount) {
    throw new SettlementProposalError("This Draft contains an ineligible COD/claim proposal. Rebuild it.");
  }
  const codLines = input.lines.filter((line) => line.kind === "cod-collected");
  const invalid = codLines.find(
    (line) =>
      !line.loadId ||
      !line.codPolicy ||
      !["off", "full", "companyShare"].includes(line.codPolicy) ||
      !line.policySource
  );
  if (invalid) {
    throw new SettlementProposalError("This draft has an invalid COD proposal snapshot. Rebuild it.");
  }
  const codSnapshots = codLines.map((line) => parseCodSourceSnapshot(line.sourceSnapshot));
  if (codSnapshots.some((snapshot) => snapshot == null)) {
    throw new SettlementProposalError("This Draft has invalid COD policy provenance. Rebuild it.");
  }
  const first = codSnapshots[0];
  if (first && codSnapshots.some((snapshot) =>
    snapshot!.orgPolicyAtDraft !== first.orgPolicyAtDraft ||
    snapshot!.driverPolicyAtDraft !== first.driverPolicyAtDraft
  )) {
    throw new SettlementProposalError("This Draft mixes incompatible COD policy provenance. Rebuild it.");
  }
  return {
    version: 1,
    orgPolicy: first?.orgPolicyAtDraft ?? null,
    driverPolicy: first?.driverPolicyAtDraft ?? null,
    appliedLabel: codPolicySummaryLabel(
      codLines.map((line) => line.codPolicy as CodSettlementPolicy)
    ),
    finalizedAt: new Date().toISOString(),
    lines: codLines.map((line) => ({
      lineId: line.id,
      loadId: line.loadId,
      policy: line.codPolicy,
      source: line.policySource,
      proposedAmountCents: line.proposedAmountCents,
      amountCents: line.amountCents,
    })),
  } as Prisma.InputJsonValue;
}

export async function readOrgCodPolicy(
  tx: Prisma.TransactionClient,
  orgId: string
): Promise<CodSettlementPolicy> {
  const row = await tx.orgConfig.findUnique({
    where: { orgId_key: { orgId, key: COD_POLICY_CONFIG_KEY } },
    select: { value: true },
  });
  return parseOrgCodPolicy(row?.value);
}

function overrideKey(sourceType: "claim" | "cod", loadId: string): string {
  return `${sourceType}:${loadId}`;
}

function indexOverrides(overrides: readonly SettlementProposalOverride[]) {
  const byKey = new Map<string, SettlementProposalOverride>();
  for (const override of overrides) {
    const key = overrideKey(override.sourceType, override.loadId);
    if (byKey.has(key)) {
      throw new SettlementProposalError(`Duplicate ${override.sourceType} override for load ${override.loadId}.`);
    }
    byKey.set(key, override);
  }
  return byKey;
}

/**
 * Server-authoritative plan, recurring, COD, and claim proposal assembly.
 * Every cents value comes from a stored integer-cents row or a money.ts-backed
 * helper. Confirmed P6 LoadCompensation is mandatory for COD recovery; Order
 * gross is never read or divided here.
 */
export async function assembleConfiguredAndProposalLines(input: {
  orgId: string;
  driverId: string;
  driverPolicy: CodSettlementPolicy | null;
  loadIds: string[];
  overrides: SettlementProposalOverride[];
  tx: Prisma.TransactionClient;
  /** Wave D: fuel purchases dated after the period end wait for the next statement. */
  periodEnd?: Date | null;
}): Promise<{ lines: AssembledSettlementLine[]; orgPolicy: CodSettlementPolicy }> {
  const { orgId, driverId, driverPolicy, loadIds, overrides, tx } = input;
  const lines: AssembledSettlementLine[] = [];
  const overrideByKey = indexOverrides(overrides);

  const plans = await tx.deductionPlan.findMany({
    where: { orgId, driverId, status: "Active" },
    orderBy: { createdAt: "asc" },
  });
  for (const plan of plans) {
    const draw = nextDrawCents(plan);
    if (draw <= 0) continue;
    lines.push({
      kind: "deduction",
      loadId: null,
      label: installmentLabel(plan.description, plan),
      amountCents: draw,
      planId: plan.id,
      recurringDeductionId: null,
      sourceType: "plan",
      proposedAmountCents: draw,
      codPolicy: null,
      policySource: null,
      overrideReason: null,
      sourceSnapshot: {
        version: 1,
        totalAmountCents: plan.totalAmountCents,
        installments: plan.installments,
        appliedBeforeCents: plan.appliedCents,
        remainingAfterCents: Math.max(0, plan.totalAmountCents - plan.appliedCents - draw),
      },
    });
  }

  const recurring = await tx.recurringDeduction.findMany({
    where: { orgId, driverId, active: true },
    orderBy: { createdAt: "asc" },
  });
  let loadedMiles = 0;
  if (recurring.some((row) => row.perMileCents > 0) && loadIds.length > 0) {
    const periodLoads = await tx.load.findMany({
      where: { id: { in: loadIds }, orgId },
      select: { distanceMiles: true },
    });
    loadedMiles = periodLoads.reduce((sum, load) => sum + (load.distanceMiles ?? 0), 0);
  }
  for (const row of recurring) {
    const amount = recurringChargeCents(row, loadedMiles);
    if (amount <= 0) continue;
    lines.push({
      kind: "deduction",
      loadId: null,
      label: row.description,
      amountCents: amount,
      planId: null,
      recurringDeductionId: row.id,
      sourceType: "recurring",
      proposedAmountCents: amount,
      codPolicy: null,
      policySource: null,
      overrideReason: null,
      sourceSnapshot: {
        version: 1,
        category: row.category,
        flatCents: row.flatCents,
        perMileCents: row.perMileCents,
        loadedMiles,
      },
    });
  }

  // Wave D sources (ACC-8 escrow, ACC-9′ fuel chargeback): each module owns
  // its own cap and snapshot; both return plain lines of the shapes above.
  lines.push(...(await assembleEscrowLines(tx, orgId, driverId)));
  lines.push(...(await assembleFuelChargebackLines(tx, orgId, driverId, input.periodEnd ?? null)));

  const orgPolicy = await readOrgCodPolicy(tx, orgId);
  const inherited = resolveCodPolicy({ driverPolicy, orgPolicy });
  const loads = loadIds.length === 0
    ? []
    : await tx.load.findMany({
        where: { id: { in: loadIds }, orgId },
        select: {
          id: true,
          orderId: true,
          loadNumber: true,
          deliveryDate: true,
          paymentMethod: true,
          collectionAmountCents: true,
          claimCents: true,
          compensation: {
            select: {
              allocationStatus: true,
              allocatedGrossCents: true,
              driverPayCents: true,
              netProfitCents: true,
            },
          },
        },
        orderBy: [{ deliveryDate: "asc" }, { id: "asc" }],
      });

  for (const load of loads) {
    const codOverride = overrideByKey.get(overrideKey("cod", load.id));
    if (load.paymentMethod === "COD") {
      const override = codOverride;
      if (override?.action === "remove") {
        throw new SettlementProposalError("COD proposals may be zeroed, not removed; use amount 0 with a reason.");
      }
      const applied = resolveCodPolicy({
        linePolicy: override?.codPolicy,
        driverPolicy,
        orgPolicy,
      });
      const compensation = load.compensation?.allocationStatus === "Confirmed"
        ? load.compensation
        : null;
      if (!compensation && (inherited.policy !== "off" || applied.policy !== "off" || (override?.amountCents ?? 0) !== 0)) {
        throw new SettlementProposalError(
          `COD load ${load.loadNumber ?? load.id} needs a confirmed per-load allocation before recovery.`
        );
      }
      const companyShareCents = compensation ? codProposalCents("companyShare", compensation) : 0;
      if (compensation && companyShareCents !== compensation.netProfitCents) {
        throw new SettlementProposalError(`COD load ${load.loadNumber ?? load.id} has a non-conserving compensation row.`);
      }
      const obligation = compensation ? { ...compensation, collectionAmountCents: load.collectionAmountCents } : null;
      const proposed = obligation ? codProposalCents(inherited.policy, obligation) : 0;
      const policyMaximum = obligation ? codProposalCents(applied.policy, obligation) : 0;
      // Policy sets the PREFILL; the ceiling is the cash the driver actually
      // collected (owner rule — see codCollectedCeilingCents). An override may
      // therefore exceed policyMaximum, but never the collected gross.
      const ceiling = obligation ? codCollectedCeilingCents(obligation) : 0;
      const amount = override?.amountCents ?? policyMaximum;
      if (amount > ceiling) {
        throw new SettlementProposalError(
          `COD recovery for load ${load.loadNumber ?? load.id} exceeds the cash collected on that load.`
        );
      }
      const snapshot: CodSourceSnapshot = {
        version: 1,
        allocationStatus: compensation ? "confirmed" : "unavailable",
        orderId: load.orderId,
        loadNumber: load.loadNumber,
        deliveryDate: load.deliveryDate?.toISOString() ?? null,
        paymentMethod: "COD",
        collectionAmountCents: load.collectionAmountCents ?? null,
        allocatedGrossCents: compensation?.allocatedGrossCents ?? 0,
        driverPayCents: compensation?.driverPayCents ?? 0,
        companyShareCents,
        orgPolicyAtDraft: orgPolicy,
        driverPolicyAtDraft: driverPolicy,
      };
      lines.push({
        kind: "cod-collected",
        loadId: load.id,
        label: `COD collected · Load ${load.loadNumber ?? load.id}`,
        amountCents: amount,
        planId: null,
        recurringDeductionId: null,
        sourceType: "cod",
        proposedAmountCents: proposed,
        codPolicy: applied.policy,
        policySource: override?.codPolicy ? "line" : inherited.source,
        overrideReason: override?.reason ?? null,
        sourceSnapshot: snapshot as unknown as Prisma.InputJsonValue,
      });
      overrideByKey.delete(overrideKey("cod", load.id));
    }

    if (load.claimCents > 0) {
      const override = overrideByKey.get(overrideKey("claim", load.id));
      const amount = override?.action === "remove" ? 0 : override?.amountCents ?? load.claimCents;
      if (amount > load.claimCents) {
        throw new SettlementProposalError(
          `Claim chargeback for load ${load.loadNumber ?? load.id} cannot exceed the recorded claim.`
        );
      }
      const snapshot: ClaimSourceSnapshot = {
        version: 1,
        loadNumber: load.loadNumber,
        claimCents: load.claimCents,
      };
      lines.push({
        kind: "deduction",
        loadId: load.id,
        label: `Claim chargeback · Load ${load.loadNumber ?? load.id}`,
        amountCents: amount,
        planId: null,
        recurringDeductionId: null,
        sourceType: "claim",
        proposedAmountCents: load.claimCents,
        codPolicy: null,
        policySource: null,
        overrideReason: override?.reason ?? null,
        sourceSnapshot: snapshot as unknown as Prisma.InputJsonValue,
      });
      overrideByKey.delete(overrideKey("claim", load.id));
    }
  }

  if (overrideByKey.size > 0) {
    throw new SettlementProposalError(
      "A proposal override referenced a load that is not eligible in this statement. Refresh the preview."
    );
  }

  return { lines, orgPolicy };
}

export function parseCodSourceSnapshot(value: unknown): CodSourceSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    row.version !== 1 ||
    !(row.allocationStatus === "confirmed" || row.allocationStatus === "unavailable") ||
    !(row.orderId === null || typeof row.orderId === "string") ||
    !(row.loadNumber === null || typeof row.loadNumber === "string") ||
    !(row.deliveryDate === null || typeof row.deliveryDate === "string") ||
    row.paymentMethod !== "COD" ||
    (row.collectionAmountCents != null && (!Number.isSafeInteger(row.collectionAmountCents) || (row.collectionAmountCents as number) < 0)) ||
    !Number.isInteger(row.allocatedGrossCents) || (row.allocatedGrossCents as number) < 0 ||
    !Number.isInteger(row.driverPayCents) || (row.driverPayCents as number) < 0 ||
    !Number.isInteger(row.companyShareCents) || (row.companyShareCents as number) < 0 ||
    (row.driverPayCents as number) > (row.allocatedGrossCents as number) ||
    (row.companyShareCents as number) !==
      (row.allocatedGrossCents as number) - (row.driverPayCents as number) ||
    !isCodSettlementPolicy(row.orgPolicyAtDraft) ||
    !(row.driverPolicyAtDraft === null || isCodSettlementPolicy(row.driverPolicyAtDraft))
  ) return null;
  if (row.allocationStatus === "unavailable" &&
      (row.allocatedGrossCents !== 0 || row.driverPayCents !== 0 || row.companyShareCents !== 0)) return null;
  return row as unknown as CodSourceSnapshot;
}

export function parseClaimSourceSnapshot(value: unknown): ClaimSourceSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    row.version !== 1 ||
    !(row.loadNumber === null || typeof row.loadNumber === "string") ||
    !Number.isInteger(row.claimCents) || (row.claimCents as number) < 0
  ) return null;
  return row as unknown as ClaimSourceSnapshot;
}

export function parsePlanSourceSnapshot(value: unknown): PlanSourceSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    row.version !== 1 ||
    !Number.isInteger(row.totalAmountCents) || (row.totalAmountCents as number) < 0 ||
    !Number.isInteger(row.installments) || (row.installments as number) < 1 ||
    !Number.isInteger(row.appliedBeforeCents) || (row.appliedBeforeCents as number) < 0 ||
    !Number.isInteger(row.remainingAfterCents) || (row.remainingAfterCents as number) < 0 ||
    (row.appliedBeforeCents as number) + (row.remainingAfterCents as number) >
      (row.totalAmountCents as number)
  ) return null;
  return row as unknown as PlanSourceSnapshot;
}

export function parseRecurringSourceSnapshot(value: unknown): RecurringSourceSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    row.version !== 1 ||
    !(row.category === null || typeof row.category === "string") ||
    !Number.isInteger(row.flatCents) || (row.flatCents as number) < 0 ||
    !Number.isInteger(row.perMileCents) || (row.perMileCents as number) < 0 ||
    !Number.isInteger(row.loadedMiles) || (row.loadedMiles as number) < 0
  ) return null;
  return row as unknown as RecurringSourceSnapshot;
}
