/**
 * ACC-6 server authority. Every accessorial write and every invoice read passes
 * through the same approval predicate. The database separately enforces tenant
 * scope, positive cents, vocabulary, one-way voids, and the billed-invoice lock.
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import { MoneyError, toCentsStrict } from "@/lib/money";
import {
  isAccessorialKind,
  type AccessorialKind,
} from "@/lib/revenue/accessorial-vocabulary";
import {
  accessorialInvoiceDescription,
  type AccessorialRow,
  type InvoiceAccessorialLine,
} from "@/lib/revenue/accessorial-view";

export const ACCESSORIAL_WRITE_ROLES = ["owner", "admin", "dispatcher", "accountant"] as const;
export const ACCESSORIAL_APPROVAL_ROLES = ["owner", "admin", "accountant"] as const;

const BILLED_STATUSES = ["Invoiced", "Sent", "Overdue", "Paid"] as const;

export class AccessorialError extends Error {
  readonly reason:
    | "invalid_input"
    | "not_found"
    | "already_billed"
    | "approval_forbidden"
    | "duplicate";

  constructor(
    reason: AccessorialError["reason"],
    message: string,
  ) {
    super(message);
    this.name = "AccessorialError";
    this.reason = reason;
  }
}

function cleanOptionalText(value: unknown, field: string): string | null {
  if (value == null) return null;
  if (typeof value !== "string") {
    throw new AccessorialError("invalid_input", `${field} must be text`);
  }
  const clean = value.trim();
  if (!clean) return null;
  if (clean.length > 500) {
    throw new AccessorialError("invalid_input", `${field} is too long`);
  }
  return clean;
}

/**
 * Interactive ACC-6 boundary is deliberately stricter than generic OCR money:
 * currency symbols, grouping separators, comma-decimals, blanks, and null all
 * refuse. After shape validation the actual dollars→cents conversion still goes
 * through money.ts's toCentsStrict authority.
 */
export function parseAccessorialAmount(value: unknown): number {
  if (value == null || (typeof value === "string" && value.trim() === "")) {
    throw new MoneyError("Accessorial amount is required");
  }
  if (typeof value !== "string" && typeof value !== "number") {
    throw new MoneyError("Accessorial amount must be a dollar amount");
  }
  if (typeof value === "string" && !/^(?:\d+|\d*\.\d{1,2})$/.test(value.trim())) {
    throw new MoneyError(`Unreadable accessorial amount: ${JSON.stringify(value)}`);
  }
  return toCentsStrict(value);
}

function rowToView(row: {
  id: string;
  loadId: string;
  vehicleId: string | null;
  kind: string;
  amountCents: number;
  billable: boolean;
  brokerApproved: boolean;
  approvalReference: string | null;
  notes: string | null;
  voidedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): AccessorialRow {
  if (!isAccessorialKind(row.kind)) {
    throw new AccessorialError("invalid_input", `Unknown stored accessorial kind: ${row.kind}`);
  }
  return {
    ...row,
    kind: row.kind,
    voidedAt: row.voidedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function invoiceFinancialsForLoad(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadId: string,
) {
  const load = await tx.load.findFirst({
    where: { id: loadId, orgId },
    select: {
      id: true,
      orderId: true,
      financials: { select: { id: true, invoiceStatus: true, invoiceNumber: true } },
      order: {
        select: {
          loads: {
            where: { financials: { isNot: null } },
            select: {
              financials: { select: { id: true, invoiceStatus: true, invoiceNumber: true } },
            },
            take: 2,
          },
        },
      },
    },
  });
  if (!load) throw new AccessorialError("not_found", "Load not found");
  const candidates = [
    ...(load.financials ? [load.financials] : []),
    ...(load.order?.loads.flatMap((row) => row.financials ? [row.financials] : []) ?? []),
  ];
  const unique = [...new Map(candidates.map((row) => [row.id, row])).values()];
  if (unique.length === 0) {
    throw new AccessorialError("invalid_input", "Add load financials before recording an accessorial");
  }
  if (unique.length > 1) {
    throw new AccessorialError("invalid_input", "Order has ambiguous invoice financials; resolve it before adding accessorials");
  }
  if (isBilledAccessorialStatus(unique[0].invoiceStatus, unique[0].invoiceNumber)) {
    throw new AccessorialError("already_billed", "This invoice is already billed; its accessorial lines are frozen");
  }
  return { load, financials: unique[0] };
}

export async function listLoadAccessorials(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadId: string,
): Promise<AccessorialRow[]> {
  const load = await tx.load.findFirst({
    where: { id: loadId, orgId },
    select: { id: true },
  });
  if (!load) throw new AccessorialError("not_found", "Load not found");

  const rows = await tx.loadAccessorial.findMany({
    where: { orgId, loadId },
    orderBy: [{ voidedAt: "asc" }, { createdAt: "desc" }],
  });
  return rows.map(rowToView);
}

export interface CreateAccessorialInput {
  kind: unknown;
  amount: unknown;
  vehicleId?: unknown;
  billable?: unknown;
  notes?: unknown;
}

export async function createLoadAccessorial(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadId: string,
  input: CreateAccessorialInput,
): Promise<AccessorialRow> {
  if (!isAccessorialKind(input.kind)) {
    throw new AccessorialError("invalid_input", "Choose a valid accessorial type");
  }
  if (input.billable !== undefined && typeof input.billable !== "boolean") {
    throw new AccessorialError("invalid_input", "billable must be true or false");
  }
  const vehicleId = cleanOptionalText(input.vehicleId, "vehicleId");
  const notes = cleanOptionalText(input.notes, "notes");
  const amountCents = parseAccessorialAmount(input.amount);

  await invoiceFinancialsForLoad(tx, orgId, loadId);
  if (vehicleId) {
    const vehicle = await tx.vehicle.findFirst({
      where: { id: vehicleId, orgId, assignedLoadId: loadId, voidedAt: null },
      select: { id: true },
    });
    if (!vehicle) {
      throw new AccessorialError("invalid_input", "Vehicle is not active on this load");
    }
  }

  try {
    const created = await tx.loadAccessorial.create({
      data: {
        orgId,
        loadId,
        vehicleId,
        kind: input.kind,
        amountCents,
        billable: input.billable === true,
        // Approval is never accepted on create; it is a separate privileged act.
        brokerApproved: false,
        approvalReference: null,
        notes,
      },
    });
    return rowToView(created);
  } catch (error) {
    if (
      typeof error === "object" && error !== null &&
      "code" in error && (error as { code?: unknown }).code === "P2002"
    ) {
      throw new AccessorialError(
        "duplicate",
        "An active accessorial of this type already exists for this load and vehicle",
      );
    }
    throw error;
  }
}

export interface MutateAccessorialInput {
  accessorialId: unknown;
  action: unknown;
  kind?: unknown;
  amount?: unknown;
  vehicleId?: unknown;
  billable?: unknown;
  notes?: unknown;
  approvalReference?: unknown;
}

export async function mutateLoadAccessorial(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadId: string,
  role: string,
  input: MutateAccessorialInput,
): Promise<AccessorialRow> {
  if (typeof input.accessorialId !== "string" || !input.accessorialId.trim()) {
    throw new AccessorialError("invalid_input", "accessorialId is required");
  }
  const existing = await tx.loadAccessorial.findFirst({
    where: { id: input.accessorialId, orgId, loadId },
  });
  if (!existing) throw new AccessorialError("not_found", "Accessorial not found");
  if (existing.voidedAt) {
    throw new AccessorialError("invalid_input", "A voided accessorial cannot be changed");
  }
  await invoiceFinancialsForLoad(tx, orgId, loadId);

  const action = input.action;
  let data: Prisma.LoadAccessorialUpdateInput;
  if (action === "approve") {
    if (!(ACCESSORIAL_APPROVAL_ROLES as readonly string[]).includes(role)) {
      throw new AccessorialError("approval_forbidden", "Only an owner, admin, or accountant can approve accessorials");
    }
    const approvalReference = cleanOptionalText(input.approvalReference, "approvalReference");
    if (!approvalReference) {
      throw new AccessorialError("invalid_input", "Written broker approval reference is required");
    }
    data = { brokerApproved: true, approvalReference };
  } else if (action === "revoke-approval") {
    if (!(ACCESSORIAL_APPROVAL_ROLES as readonly string[]).includes(role)) {
      throw new AccessorialError("approval_forbidden", "Only an owner, admin, or accountant can revoke approval");
    }
    data = { brokerApproved: false, approvalReference: null };
  } else if (action === "void") {
    data = { voidedAt: new Date() };
  } else if (action === "update") {
    if (input.kind !== undefined && !isAccessorialKind(input.kind)) {
      throw new AccessorialError("invalid_input", "Choose a valid accessorial type");
    }
    if (input.billable !== undefined && typeof input.billable !== "boolean") {
      throw new AccessorialError("invalid_input", "billable must be true or false");
    }
    // Editing money/scope revokes approval. The broker approved the old facts,
    // not whatever the client is replacing them with.
    const changesMoneyOrScope =
      input.amount !== undefined || input.kind !== undefined || input.vehicleId !== undefined;
    if (input.vehicleId !== undefined && input.vehicleId !== null && input.vehicleId !== "") {
      const vehicleId = cleanOptionalText(input.vehicleId, "vehicleId");
      const vehicle = await tx.vehicle.findFirst({
        where: { id: vehicleId!, orgId, assignedLoadId: loadId, voidedAt: null },
        select: { id: true },
      });
      if (!vehicle) {
        throw new AccessorialError("invalid_input", "Vehicle is not active on this load");
      }
    }
    data = {
      ...(input.kind !== undefined ? { kind: input.kind as AccessorialKind } : {}),
      ...(input.amount !== undefined ? { amountCents: parseAccessorialAmount(input.amount) } : {}),
      ...(input.vehicleId !== undefined ? { vehicle: input.vehicleId == null || input.vehicleId === ""
        ? { disconnect: true }
        : { connect: { orgId_id: { orgId, id: cleanOptionalText(input.vehicleId, "vehicleId")! } } } } : {}),
      ...(input.billable !== undefined ? { billable: input.billable } : {}),
      ...(input.notes !== undefined ? { notes: cleanOptionalText(input.notes, "notes") } : {}),
      ...(changesMoneyOrScope ? { brokerApproved: false, approvalReference: null } : {}),
    };
  } else {
    throw new AccessorialError("invalid_input", "Unknown accessorial action");
  }

  try {
    const updated = await tx.loadAccessorial.update({
      where: { orgId_id: { orgId, id: existing.id } },
      data,
    });
    return rowToView(updated);
  } catch (error) {
    if (
      typeof error === "object" && error !== null &&
      "code" in error && (error as { code?: unknown }).code === "P2002"
    ) {
      throw new AccessorialError(
        "duplicate",
        "An active accessorial of this type already exists for this load and vehicle",
      );
    }
    throw error;
  }
}

export async function approvedInvoiceAccessorials(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadId: string,
): Promise<InvoiceAccessorialLine[]> {
  const load = await tx.load.findFirst({
    where: { id: loadId, orgId },
    select: { orderId: true },
  });
  if (!load) throw new AccessorialError("not_found", "Load not found");
  const rows = await tx.loadAccessorial.findMany({
    where: {
      orgId,
      ...(load.orderId
        ? { load: { is: { orgId, orderId: load.orderId } } }
        : { loadId }),
      voidedAt: null,
      billable: true,
      brokerApproved: true,
    },
    include: { vehicle: { select: { vehicleInfo: true, rawVin: true } } },
    orderBy: [{ kind: "asc" }, { createdAt: "asc" }],
  });
  return rows.map((row) => {
    if (!isAccessorialKind(row.kind)) {
      throw new AccessorialError("invalid_input", `Unknown stored accessorial kind: ${row.kind}`);
    }
    return {
      id: row.id,
      kind: row.kind,
      description: accessorialInvoiceDescription(row.kind),
      vehicle: row.vehicle
        ? [row.vehicle.vehicleInfo, row.vehicle.rawVin].filter(Boolean).join(" · ") || null
        : null,
      amountCents: row.amountCents,
    };
  });
}

export async function assertAccessorialProjection(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadId: string,
  expectedCents: number,
): Promise<void> {
  const load = await tx.load.findFirst({
    where: { id: loadId, orgId },
    select: { orderId: true },
  });
  if (!load) throw new AccessorialError("not_found", "Load not found");
  const aggregate = await tx.loadAccessorial.aggregate({
    where: {
      orgId,
      ...(load.orderId
        ? { load: { is: { orgId, orderId: load.orderId } } }
        : { loadId }),
      voidedAt: null,
      billable: true,
      brokerApproved: true,
    },
    _sum: { amountCents: true },
  });
  if ((aggregate._sum.amountCents ?? 0) !== expectedCents) {
    throw new AccessorialError(
      "invalid_input",
      "Accessorial invoice projection does not match its approved ledger",
    );
  }
}

export function isBilledAccessorialStatus(status: string, invoiceNumber: string | null): boolean {
  return invoiceNumber !== null || (BILLED_STATUSES as readonly string[]).includes(status);
}
