/** Database-owned void cutover; previews cannot activate this through an env flag. */
import "server-only";
import type { Prisma } from "@prisma/client";
import { PostPaymentError } from "@/lib/payments/payment-errors";

export async function authorizeInvoiceVoidTx(tx: Prisma.TransactionClient): Promise<void> {
  const rows = await tx.$queryRawUnsafe<Array<{ enabled: boolean }>>(
    "SELECT public.invoice_void_writes_enabled() AS enabled",
  );
  if (rows[0]?.enabled !== true) {
    throw new PostPaymentError("cutover_pending", "Invoice voids are paused until the compatible deployment cutover is complete");
  }
  await tx.$executeRawUnsafe("SET LOCAL app.invoice_void_write = 'on'");
}

/** A generic load edit cannot reissue an explicitly voided invoice. */
export function assertInvoiceNotVoided(load: { financials: { invoiceVoidedAt?: Date | null; invoiceStatus: string } | null }, requestedStatus?: string | null): void {
  if (requestedStatus === "Pending" && ["Invoiced", "Sent", "Overdue"].includes(load.financials?.invoiceStatus ?? "")) {
    throw new PostPaymentError("invoice_sealed", "Use Void invoice with an explicit reason to unbill an issued invoice.");
  }
  if (load.financials?.invoiceVoidedAt && requestedStatus && requestedStatus !== "Pending") {
    throw new PostPaymentError("invoice_sealed", "This invoice was voided. Use Generate invoice to issue a new invoice.");
  }
}
