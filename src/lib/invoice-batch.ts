import { captureError } from "@/lib/observe";
import { createInvoice } from "@/lib/invoice";
import type { OrgSession } from "@/lib/require-auth";
import type { InvoiceBatchItem, InvoiceBatchResult } from "@/lib/invoice-batch-shared";

export { INVOICE_BATCH_CAP } from "@/lib/invoice-batch-shared";

/** Each createInvoice call owns its transaction; one bad load never rolls back its siblings. */
export async function createInvoiceBatch(
  loadIds: readonly string[],
  orgId: string,
  actor: OrgSession
): Promise<InvoiceBatchResult> {
  const createOne = async (loadId: string): Promise<InvoiceBatchItem> => {
    try {
      const result = await createInvoice(loadId, orgId, actor);
      if (result.ok && result.created) {
        return { loadId, status: "created", invoiceNumber: result.invoiceNumber };
      }
      return {
        loadId,
        status: "skipped",
        invoiceNumber: result.invoiceNumber,
        reason: result.ok ? "already invoiced" : result.message,
      };
    } catch (error) {
      captureError(error, { scope: "invoice.batch", extra: { orgId, loadId } });
      return { loadId, status: "skipped", reason: "unexpected error" };
    }
  };

  // Invoice creation owns network side effects (QBO/email). A small worker pool
  // avoids a 50-load serial timeout without launching an unbounded request burst.
  const ids = [...new Set(loadIds)];
  const results: InvoiceBatchItem[] = [];
  for (let offset = 0; offset < ids.length; offset += 5) {
    results.push(...await Promise.all(ids.slice(offset, offset + 5).map(createOne)));
  }
  const created = results.filter((item) => item.status === "created").length;
  return { created, skipped: results.length - created, results };
}
