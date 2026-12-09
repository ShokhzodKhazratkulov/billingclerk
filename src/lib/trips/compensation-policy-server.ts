import "server-only";

import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { logActionCritical } from "@/lib/audit-critical";
import { lockLoadDriverRowsTx } from "@/lib/p6/load-update-guard";
import type { OrgSession } from "@/lib/require-auth";
import type {
  TripCompensationPolicyRevisionInput,
  TripCompensationPolicyView,
} from "./compensation-contract";
import type { TripCompensationPolicyInput } from "./types";
import type { CompensationBasis } from "./vocabulary";

const policySelect = {
  id: true,
  orgId: true,
  driverId: true,
  executionScope: true,
  basis: true,
  percentBps: true,
  flatCents: true,
  perVehicleCents: true,
  perMileCents: true,
  perStopCents: true,
  effectiveFrom: true,
  effectiveTo: true,
  updatedAt: true,
  driver: { select: { name: true } },
} satisfies Prisma.DriverCompensationPolicySelect;

type PolicyRow = Prisma.DriverCompensationPolicyGetPayload<{
  select: typeof policySelect;
}>;

export type TripCompensationPolicyFailureCode =
  | "driver_not_found"
  | "policy_not_found"
  | "policy_window_invalid";

export class TripCompensationPolicyError extends Error {
  constructor(
    readonly code: TripCompensationPolicyFailureCode,
    message: string
  ) {
    super(message);
    this.name = "TripCompensationPolicyError";
  }
}

function policyLockKey(orgId: string, driverId: string): string {
  return `trip-comp-policy:${orgId}:${driverId}`;
}

export async function takeTripCompensationPolicyLock(
  tx: Prisma.TransactionClient,
  orgId: string,
  driverId: string
): Promise<void> {
  await takeAdvisoryXactLock(tx, policyLockKey(orgId, driverId));
}

export function tripCompensationPolicyView(row: PolicyRow): TripCompensationPolicyView {
  return {
    id: row.id,
    driverId: row.driverId,
    driverName: row.driver.name,
    executionScope: "Trip",
    basis: row.basis as CompensationBasis,
    percentBps: row.percentBps,
    flatCents: row.flatCents,
    perVehicleCents: row.perVehicleCents,
    perMileCents: row.perMileCents,
    perStopCents: row.perStopCents,
    effectiveFrom: row.effectiveFrom.toISOString(),
    effectiveTo: row.effectiveTo?.toISOString() ?? null,
  };
}

function calculatorPolicy(row: PolicyRow): TripCompensationPolicyInput {
  return {
    id: row.id,
    basis: row.basis as CompensationBasis,
    percentBps: row.percentBps,
    flatCents: row.flatCents,
    perVehicleCents: row.perVehicleCents,
    perMileCents: row.perMileCents,
    perStopCents: row.perStopCents,
  };
}

export async function resolveTripCompensationPolicyTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  driverId: string,
  asOf: Date
): Promise<{ row: PolicyRow; input: TripCompensationPolicyInput } | null> {
  const row = await tx.driverCompensationPolicy.findFirst({
    where: {
      orgId,
      driverId,
      executionScope: "Trip",
      effectiveFrom: { lte: asOf },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: asOf } }],
    },
    orderBy: [{ effectiveFrom: "desc" }, { id: "desc" }],
    select: policySelect,
  });
  return row ? { row, input: calculatorPolicy(row) } : null;
}

export async function listTripCompensationPoliciesTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  driverId?: string
): Promise<TripCompensationPolicyView[]> {
  const rows = await tx.driverCompensationPolicy.findMany({
    where: {
      orgId,
      executionScope: "Trip",
      ...(driverId ? { driverId } : {}),
    },
    orderBy: [{ driverId: "asc" }, { effectiveFrom: "desc" }],
    select: policySelect,
  });
  return rows.map(tripCompensationPolicyView);
}

function policyData(input: TripCompensationPolicyRevisionInput) {
  return {
    basis: input.basis,
    percentBps: input.percentBps ?? null,
    flatCents: input.flatCents ?? null,
    perVehicleCents: input.perVehicleCents ?? null,
    perMileCents: input.perMileCents ?? null,
    perStopCents: input.perStopCents ?? null,
  };
}

/** Close the active revision and append a new immutable Trip-scoped revision. */
export async function reviseTripCompensationPolicyTx(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  input: TripCompensationPolicyRevisionInput
): Promise<TripCompensationPolicyView> {
  const locked = await lockLoadDriverRowsTx(tx, actor.orgId, [input.driverId]);
  if (locked.length !== 1) {
    throw new TripCompensationPolicyError("driver_not_found", "Driver not found.");
  }
  await takeTripCompensationPolicyLock(tx, actor.orgId, input.driverId);

  const effectiveFrom = input.effectiveFrom ? new Date(input.effectiveFrom) : new Date();
  const latest = await tx.driverCompensationPolicy.findFirst({
    where: { orgId: actor.orgId, driverId: input.driverId, executionScope: "Trip" },
    orderBy: [{ effectiveFrom: "desc" }, { id: "desc" }],
    select: policySelect,
  });
  const floor = latest?.effectiveTo ?? latest?.effectiveFrom;
  if (floor && effectiveFrom < floor) {
    throw new TripCompensationPolicyError(
      "policy_window_invalid",
      `The new policy cannot start before ${floor.toISOString()}.`
    );
  }
  if (latest?.effectiveTo === null) {
    const closed = await tx.driverCompensationPolicy.updateMany({
      where: { id: latest.id, orgId: actor.orgId, effectiveTo: null },
      data: { effectiveTo: effectiveFrom },
    });
    if (closed.count !== 1) {
      throw new TripCompensationPolicyError(
        "policy_window_invalid",
        "The active policy changed concurrently. Refresh and try again."
      );
    }
  }

  const created = await tx.driverCompensationPolicy.create({
    data: {
      orgId: actor.orgId,
      driverId: input.driverId,
      executionScope: "Trip",
      ...policyData(input),
      effectiveFrom,
    },
    select: policySelect,
  });
  const view = tripCompensationPolicyView(created);
  await logActionCritical(actor, {
    action: "trip.compensation_policy.revise",
    entityType: "DriverCompensationPolicy",
    entityId: created.id,
    changes: {
      before: latest ? tripCompensationPolicyView(latest) : null,
      after: view,
    },
    route: "POST /api/trips/compensation-policies",
  }, tx);
  return view;
}

export async function endTripCompensationPolicyTx(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  input: { driverId: string; effectiveTo?: string }
): Promise<TripCompensationPolicyView> {
  const locked = await lockLoadDriverRowsTx(tx, actor.orgId, [input.driverId]);
  if (locked.length !== 1) {
    throw new TripCompensationPolicyError("driver_not_found", "Driver not found.");
  }
  await takeTripCompensationPolicyLock(tx, actor.orgId, input.driverId);
  const current = await tx.driverCompensationPolicy.findFirst({
    where: {
      orgId: actor.orgId,
      driverId: input.driverId,
      executionScope: "Trip",
      effectiveTo: null,
    },
    select: policySelect,
  });
  if (!current) {
    throw new TripCompensationPolicyError("policy_not_found", "No active Trip pay policy exists.");
  }
  const effectiveTo = input.effectiveTo ? new Date(input.effectiveTo) : new Date();
  if (effectiveTo < current.effectiveFrom) {
    throw new TripCompensationPolicyError(
      "policy_window_invalid",
      `The policy cannot end before ${current.effectiveFrom.toISOString()}.`
    );
  }
  const endedCount = await tx.driverCompensationPolicy.updateMany({
    where: { id: current.id, orgId: actor.orgId, effectiveTo: null },
    data: { effectiveTo },
  });
  if (endedCount.count !== 1) {
    throw new TripCompensationPolicyError(
      "policy_window_invalid",
      "The active policy changed concurrently. Refresh and try again."
    );
  }
  const ended = await tx.driverCompensationPolicy.findFirstOrThrow({
    where: { id: current.id, orgId: actor.orgId },
    select: policySelect,
  });
  const view = tripCompensationPolicyView(ended);
  await logActionCritical(actor, {
    action: "trip.compensation_policy.end",
    entityType: "DriverCompensationPolicy",
    entityId: current.id,
    changes: {
      before: tripCompensationPolicyView(current),
      after: view,
    },
    route: "DELETE /api/trips/compensation-policies",
  }, tx);
  return view;
}
