import { isDriverCollectionMethod } from "@/lib/collection-method";
import "server-only";

import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import type { OrgSession } from "@/lib/require-auth";
import type { FactorAuditContext } from "@/lib/factoring/factors";
import { factorWire, type FactorWire } from "@/lib/factoring/factor-vocabulary";

export class FactorAssignmentError extends Error {
  constructor(
    readonly reason:
      | "financials_not_found"
      | "factor_not_found"
      | "factor_archived"
      | "not_invoiceable",
    message: string,
  ) {
    super(message);
    this.name = "FactorAssignmentError";
  }
}

export interface FactorAssignmentWire {
  financialsId: string;
  loadId: string;
  assignedFactor: FactorWire | null;
}

async function lockedFinancials(
  tx: Prisma.TransactionClient,
  orgId: string,
  financialsId: string,
  allowCod = false,
) {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Financials"
    WHERE id = ${financialsId} AND "orgId" = ${orgId}
    FOR UPDATE
  `;
  if (locked.length !== 1) {
    throw new FactorAssignmentError("financials_not_found", "Invoice financials not found");
  }
  const row = await tx.financials.findFirst({
    where: { id: financialsId, orgId },
    select: {
      id: true,
      loadId: true,
      assignedFactorId: true,
      invoiceStatus: true,
      invoiceNumber: true,
      load: { select: { paymentMethod: true } },
    },
  });
  if (!row) {
    throw new FactorAssignmentError("financials_not_found", "Invoice financials not found");
  }
  if (!allowCod && isDriverCollectionMethod(row.load.paymentMethod)) {
    throw new FactorAssignmentError(
      "not_invoiceable",
      "COD loads do not enter the invoice factoring lifecycle",
    );
  }
  return row;
}

async function assignmentResult(
  tx: Prisma.TransactionClient,
  orgId: string,
  financialsId: string,
): Promise<FactorAssignmentWire> {
  const row = await tx.financials.findFirst({
    where: { id: financialsId, orgId },
    select: {
      id: true,
      loadId: true,
      assignedFactor: {
        include: { _count: { select: { assigned: true } } },
      },
    },
  });
  if (!row) {
    throw new FactorAssignmentError("financials_not_found", "Invoice financials not found");
  }
  return {
    financialsId: row.id,
    loadId: row.loadId,
    assignedFactor: row.assignedFactor ? factorWire(row.assignedFactor) : null,
  };
}

async function auditAssignment(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  audit: Omit<FactorAuditContext, "actor">,
  row: {
    id: string;
    loadId: string;
    assignedFactorId: string | null;
    invoiceStatus: string;
    invoiceNumber: string | null;
    load: { paymentMethod: string };
  },
  assignedFactorId: string | null,
): Promise<void> {
  await logActionCritical(
    actor,
    {
      action: assignedFactorId ? "invoice.factor.assign" : "invoice.factor.release",
      entityType: "Financials",
      entityId: row.id,
      changes: {
        before: { assignedFactorId: row.assignedFactorId },
        after: { assignedFactorId },
        loadId: row.loadId,
        invoiceStatus: row.invoiceStatus,
        invoiceNumber: row.invoiceNumber,
        // Assignment is a remit-to control only. It deliberately records no
        // advanced/fee/reserve state; ACC-1 payment rows remain authoritative.
        establishesAdvance: false,
      },
      route: audit.route,
      ip: audit.ip,
      userAgent: audit.userAgent,
    },
    tx,
  );
}

export async function assignFactor(
  tx: Prisma.TransactionClient,
  orgId: string,
  financialsId: string,
  factorId: string,
  audit: FactorAuditContext,
): Promise<FactorAssignmentWire> {
  const row = await lockedFinancials(tx, orgId, financialsId);
  const factorLock = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Factor"
    WHERE id = ${factorId} AND "orgId" = ${orgId}
    FOR SHARE
  `;
  if (factorLock.length !== 1) {
    throw new FactorAssignmentError("factor_not_found", "Factor not found");
  }
  const factor = await tx.factor.findFirst({ where: { id: factorId, orgId } });
  if (!factor) throw new FactorAssignmentError("factor_not_found", "Factor not found");
  if (factor.archivedAt) {
    throw new FactorAssignmentError("factor_archived", "Archived factors cannot receive new assignments");
  }
  if (row.assignedFactorId !== factor.id) {
    await tx.financials.update({
      where: { id: row.id },
      data: { assignedFactorId: factor.id },
    });
    await auditAssignment(tx, audit.actor, audit, row, factor.id);
  }
  return assignmentResult(tx, orgId, row.id);
}

export async function releaseFactor(
  tx: Prisma.TransactionClient,
  orgId: string,
  financialsId: string,
  audit: FactorAuditContext,
): Promise<FactorAssignmentWire> {
  const row = await lockedFinancials(tx, orgId, financialsId, true);
  if (row.assignedFactorId !== null) {
    await tx.financials.update({
      where: { id: row.id },
      data: { assignedFactorId: null },
    });
    await auditAssignment(tx, audit.actor, audit, row, null);
  }
  return assignmentResult(tx, orgId, row.id);
}
