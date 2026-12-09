import { describe, expect, it } from "vitest";
import { canonicalizeFingerprintInput, SourceFingerprintError } from "@/lib/inbox/fingerprint";
import type { DunningPayload } from "@/lib/ar-agent/dunning-payload";
import {
  arDunningProposalHash,
  dunningPayloadForStorage,
} from "@/lib/ar-agent/dunning-cards";

function payload(dueDate: Date | string | null): DunningPayload {
  return {
    financialsId: "fin-1",
    customerId: "customer-1",
    level: 1,
    context: {
      level: 1,
      brokerName: "Acme Broker",
      orgName: "Example Carrier",
      items: [
        {
          financialsId: "fin-1",
          invoiceNumber: null,
          loadNumber: "L-100",
          loadId: "load-1",
          grossRateCents: 125_000,
          dueDate,
          daysPastDue: 7,
          perInvoiceLevel: 1,
        },
      ],
      totalCents: 125_000,
      brokenPromise: { promisedDate: dueDate },
    },
    subject: "Payment reminder",
    body: "Please remit payment.",
  };
}

describe("dunning proposal JSON boundary", () => {
  it("normalizes Prisma Date values to the same UTC date-day as string values", () => {
    const fromPrisma = payload(new Date("2026-07-15T00:00:00.000Z"));
    const fromWire = payload("2026-07-15");

    expect(dunningPayloadForStorage(fromPrisma)).toEqual(fromWire);
    expect(arDunningProposalHash(fromPrisma)).toBe(arDunningProposalHash(fromWire));
  });

  it("keeps the generic canonicalizer strict while making the stored payload JSON-safe", () => {
    const fromPrisma = payload(new Date("2026-07-15T00:00:00.000Z"));

    expect(() => canonicalizeFingerprintInput(fromPrisma)).toThrow(SourceFingerprintError);
    expect(() => canonicalizeFingerprintInput(dunningPayloadForStorage(fromPrisma))).not.toThrow();
  });

  it("rejects an invalid internal date instead of hashing or dropping it", () => {
    expect(() => dunningPayloadForStorage(payload("not-a-date"))).toThrow(/invalid date/);
  });
});
