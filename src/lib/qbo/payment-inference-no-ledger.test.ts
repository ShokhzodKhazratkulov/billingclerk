import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const syncSource = readFileSync(new URL("./invoice-sync.ts", import.meta.url), "utf8");
const inferenceSource = readFileSync(new URL("./payment-inference.ts", import.meta.url), "utf8");

describe("QBO amount-less payment inference", () => {
  it("does not fabricate a payment row or measured cache", () => {
    expect(inferenceSource).not.toContain('from "@/lib/payments/post-payment"');
    expect(inferenceSource).not.toMatch(/invoicePayment\.(create|update|upsert)/);

    const syncStart = syncSource.indexOf("export async function syncPaymentsFromQbo");
    expect(syncStart).toBeGreaterThan(-1);
    const syncBody = syncSource.slice(syncStart);
    expect(syncBody).not.toMatch(/paidAmountCents\s*:/);
    expect(syncBody).not.toMatch(/writeOffCents\s*:/);
    expect(inferenceSource).not.toMatch(/paidAmountCents\s*:/);
    expect(inferenceSource).not.toMatch(/writeOffCents\s*:/);
  });
});
