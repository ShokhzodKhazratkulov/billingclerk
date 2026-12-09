/** Client-safe batch contract: no DB, auth, or invoice-generation imports. */
export const INVOICE_BATCH_CAP = 50;

export interface InvoiceBatchItem {
  loadId: string;
  status: "created" | "skipped";
  invoiceNumber?: string;
  reason?: string;
}

export interface InvoiceBatchResult {
  created: number;
  skipped: number;
  results: InvoiceBatchItem[];
}

function summaryReason(reason: string | undefined): string {
  const plain = reason?.replace(/<[^>]+>/g, "").trim() || "unknown reason";
  if (/mark it Delivered/i.test(plain)) return "not delivered";
  if (/^COD load/i.test(plain)) return "COD — no invoice required";
  if (/no broker\/customer/i.test(plain)) return "missing broker/customer";
  if (/no financials/i.test(plain)) return "missing financials";
  if (/No load found/i.test(plain)) return "load not found";
  if (/^Load .* — Missing/i.test(plain)) return "missing invoice documents";
  return plain;
}

export function summarizeInvoiceBatch(result: InvoiceBatchResult): string {
  const reasons = new Map<string, number>();
  for (const item of result.results) {
    if (item.status !== "skipped") continue;
    const reason = summaryReason(item.reason);
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  const detail = [...reasons].map(([reason, count]) => `${reason}: ${count}`).join("; ");
  return `${result.created} created, ${result.skipped} skipped${detail ? ` (${detail})` : ""}`;
}
