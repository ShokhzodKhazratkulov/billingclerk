/**
 * Client-safe ACC-6 shapes and display derivations. No server imports (C-8).
 */
import { invoiceFaceValueCents, type Cents } from "@/lib/money";
import {
  ACCESSORIAL_KIND_LABELS,
  type AccessorialKind,
} from "@/lib/revenue/accessorial-vocabulary";

export interface AccessorialRow {
  id: string;
  loadId: string;
  vehicleId: string | null;
  kind: AccessorialKind;
  amountCents: Cents;
  billable: boolean;
  brokerApproved: boolean;
  approvalReference: string | null;
  notes: string | null;
  voidedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InvoiceAccessorialLine {
  id: string;
  kind: AccessorialKind;
  description: string;
  vehicle: string | null;
  amountCents: Cents;
}

export function accessorialLabel(kind: AccessorialKind): string {
  return ACCESSORIAL_KIND_LABELS[kind];
}

export function approvedBillableAccessorialCents(
  rows: readonly Pick<AccessorialRow, "amountCents" | "billable" | "brokerApproved" | "voidedAt">[],
): Cents {
  return rows.reduce((total, row) => {
    if (row.voidedAt !== null || !row.billable || !row.brokerApproved) return total;
    return invoiceFaceValueCents(total, row.amountCents);
  }, 0);
}

export function accessorialInvoiceDescription(kind: AccessorialKind): string {
  return `Accessorial — ${ACCESSORIAL_KIND_LABELS[kind]}`;
}
