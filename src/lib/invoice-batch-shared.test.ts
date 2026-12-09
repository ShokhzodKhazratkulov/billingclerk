import { describe, expect, it } from "vitest";
import { summarizeInvoiceBatch } from "./invoice-batch-shared";

describe("summarizeInvoiceBatch", () => {
  it("groups skipped reasons and strips Telegram markup", () => {
    expect(summarizeInvoiceBatch({
      created: 2,
      skipped: 3,
      results: [
        { loadId: "1", status: "created" },
        { loadId: "2", status: "created" },
        { loadId: "3", status: "skipped", reason: "already invoiced" },
        { loadId: "4", status: "skipped", reason: "already invoiced" },
        { loadId: "5", status: "skipped", reason: "Load L-5 is In Transit — mark it Delivered before invoicing." },
      ],
    })).toBe("2 created, 3 skipped (already invoiced: 2; not delivered: 1)");
  });

  it("groups document-gate refusals without repeating per-load copy", () => {
    expect(summarizeInvoiceBatch({
      created: 0,
      skipped: 2,
      results: [
        { loadId: "1", status: "skipped", reason: "Load L-1 — Missing signed BOL before invoicing." },
        { loadId: "2", status: "skipped", reason: "Load L-2 — Missing rate confirmation before invoicing." },
      ],
    })).toBe("0 created, 2 skipped (missing invoice documents: 2)");
  });
});
