import "server-only";

import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import { parseDateDayStrict } from "@/lib/date-utils";
import type { OrgSession } from "@/lib/require-auth";
import {
  factorWire,
  type FactorCreateInput,
  type FactorUpdateInput,
  type FactorWire,
} from "@/lib/factoring/factor-vocabulary";

export class FactorError extends Error {
  constructor(
    readonly reason: "not_found" | "archived",
    message: string,
  ) {
    super(message);
    this.name = "FactorError";
  }
}

export interface FactorAuditContext {
  actor: OrgSession;
  route: string;
  ip?: string;
  userAgent?: string;
}

function contractDate(value: string | null | undefined): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const parsed = parseDateDayStrict(value);
  if (!parsed) throw new TypeError("contractExpiresOn must be a real YYYY-MM-DD date");
  return parsed;
}

const factorInclude = { _count: { select: { assigned: true } } } as const;

export async function listFactors(
  tx: Prisma.TransactionClient,
  orgId: string,
  includeArchived = false,
): Promise<FactorWire[]> {
  const rows = await tx.factor.findMany({
    where: { orgId, ...(includeArchived ? {} : { archivedAt: null }) },
    include: factorInclude,
    orderBy: [{ archivedAt: "asc" }, { name: "asc" }, { id: "asc" }],
  });
  return rows.map(factorWire);
}

export async function createFactor(
  tx: Prisma.TransactionClient,
  orgId: string,
  input: FactorCreateInput,
  audit: FactorAuditContext,
): Promise<FactorWire> {
  const created = await tx.factor.create({
    data: {
      orgId,
      name: input.name,
      contactEmail: input.contactEmail ?? null,
      contactPhone: input.contactPhone ?? null,
      remitToAddress: input.remitToAddress ?? null,
      advanceRatePercent: input.advanceRatePercent ?? null,
      feePercent: input.feePercent ?? null,
      recourse: input.recourse ?? true,
      contractExpiresAt: contractDate(input.contractExpiresOn) ?? null,
    },
    include: factorInclude,
  });
  await logActionCritical(
    audit.actor,
    {
      action: "factor.create",
      entityType: "Factor",
      entityId: created.id,
      changes: {
        after: {
          name: created.name,
          advanceRatePercent: created.advanceRatePercent,
          feePercent: created.feePercent,
          recourse: created.recourse,
          contractExpiresAt: created.contractExpiresAt,
          hasNoaStamp: false,
        },
      },
      route: audit.route,
      ip: audit.ip,
      userAgent: audit.userAgent,
    },
    tx,
  );
  return factorWire(created);
}

export async function updateFactor(
  tx: Prisma.TransactionClient,
  orgId: string,
  input: FactorUpdateInput,
  audit: FactorAuditContext,
): Promise<FactorWire> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Factor"
    WHERE id = ${input.id} AND "orgId" = ${orgId}
    FOR UPDATE
  `;
  if (locked.length !== 1) throw new FactorError("not_found", "Factor not found");
  const before = await tx.factor.findFirst({
    where: { id: input.id, orgId },
    include: factorInclude,
  });
  if (!before) throw new FactorError("not_found", "Factor not found");

  const updated = await tx.factor.update({
    where: { id: before.id },
    data: {
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.contactEmail === undefined ? {} : { contactEmail: input.contactEmail }),
      ...(input.contactPhone === undefined ? {} : { contactPhone: input.contactPhone }),
      ...(input.remitToAddress === undefined ? {} : { remitToAddress: input.remitToAddress }),
      ...(input.advanceRatePercent === undefined
        ? {}
        : { advanceRatePercent: input.advanceRatePercent }),
      ...(input.feePercent === undefined ? {} : { feePercent: input.feePercent }),
      ...(input.recourse === undefined ? {} : { recourse: input.recourse }),
      ...(input.contractExpiresOn === undefined
        ? {}
        : { contractExpiresAt: contractDate(input.contractExpiresOn) }),
      ...(input.archived === undefined
        ? {}
        : { archivedAt: input.archived ? new Date() : null }),
    },
    include: factorInclude,
  });
  await logActionCritical(
    audit.actor,
    {
      action: input.archived === true
        ? "factor.archive"
        : input.archived === false
          ? "factor.restore"
          : "factor.update",
      entityType: "Factor",
      entityId: updated.id,
      changes: {
        before: {
          name: before.name,
          advanceRatePercent: before.advanceRatePercent,
          feePercent: before.feePercent,
          recourse: before.recourse,
          contractExpiresAt: before.contractExpiresAt,
          archivedAt: before.archivedAt,
          hasNoaStamp: Boolean(before.noaStampFileKey),
        },
        after: {
          name: updated.name,
          advanceRatePercent: updated.advanceRatePercent,
          feePercent: updated.feePercent,
          recourse: updated.recourse,
          contractExpiresAt: updated.contractExpiresAt,
          archivedAt: updated.archivedAt,
          hasNoaStamp: Boolean(updated.noaStampFileKey),
        },
      },
      route: audit.route,
      ip: audit.ip,
      userAgent: audit.userAgent,
    },
    tx,
  );
  return factorWire(updated);
}
