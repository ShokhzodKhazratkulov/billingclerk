import { describe, expect, it } from "vitest";
import {
  buildBillingAuditPreview,
  canonicalBillingAuditInvoices,
  type BillingAuditEvidenceSource,
  type BillingAuditInvoice,
  type BillingAuditLoadRecord,
} from "./billing-audit-preview";

function invoice(
  overrides: Partial<BillingAuditInvoice> = {}
): BillingAuditInvoice {
  return {
    invoiceId: "fin-1",
    basis: "load",
    status: "Sent",
    grossCents: 60_000,
    invoiceNumber: "INV-1",
    customerId: "customer-1",
    brokerName: "Measured Broker",
    primaryLoadId: "load-1",
    loadIds: ["load-1"],
    loadNumbers: ["00402845"],
    references: ["00402845", "INV-1"],
    ...overrides,
  };
}

function source(
  overrides: Partial<BillingAuditEvidenceSource> = {}
): BillingAuditEvidenceSource {
  return {
    sourceId: "gmail-message-1",
    channel: "gmail",
    coverage: "complete_source",
    statedTotalCents: 60_000,
    entries: [
      {
        entryId: "line-1",
        amountCents: 60_000,
        payerName: "Measured Broker",
        claimedReferences: ["00402845"],
      },
    ],
    ...overrides,
  };
}

describe("canonicalBillingAuditInvoices", () => {
  it("collapses split loads onto order money and retains every source reference", () => {
    const orderFinancials = {
      id: "order-fin-1",
      grossRate: 100_000,
      invoiceAccessorialCents: 25_000,
      invoiceStatus: "Sent",
      invoiceNumber: "ORDER-INV-1",
    };
    const order = {
      externalOrderId: "BROKER-ORDER-9",
      customerId: "customer-split",
      customerName: "Split Broker",
      financials: orderFinancials,
      vehicles: [
        { normalizedVin: "1HGCM82633A004352" },
        { normalizedVin: "1M8GDM9AXKP042788" },
      ],
    };
    const loads: BillingAuditLoadRecord[] = [
      {
        id: "split-b",
        loadNumber: "LOAD-B",
        vin: "1M8GDM9AXKP042788",
        customerId: "customer-split",
        customerName: "Split Broker",
        financials: {
          id: "legacy-ignored",
          grossRate: 40_000,
          invoiceStatus: "Pending",
          invoiceNumber: null,
        },
        order,
      },
      {
        id: "split-a",
        loadNumber: "LOAD-A",
        vin: "1HGCM82633A004352",
        customerId: "customer-split",
        customerName: "Split Broker",
        financials: null,
        order,
      },
      {
        id: "legacy-load",
        loadNumber: "LEGACY-7",
        vin: null,
        customerId: "customer-legacy",
        customerName: "Legacy Broker",
        financials: {
          id: "legacy-fin-7",
          grossRate: 70_000,
          invoiceStatus: "Invoiced",
          invoiceNumber: "LEGACY-INV-7",
        },
        order: null,
      },
    ];

    const result = canonicalBillingAuditInvoices(loads);

    expect(result).toHaveLength(2);
    expect(result.find((row) => row.invoiceId === "order-fin-1")).toMatchObject({
      basis: "order",
      grossCents: 125_000,
      primaryLoadId: "split-a",
      loadIds: ["split-a", "split-b"],
      loadNumbers: ["LOAD-A", "LOAD-B"],
    });
    expect(
      result.find((row) => row.invoiceId === "order-fin-1")?.references
    ).toEqual(
      expect.arrayContaining([
        "LOAD-A",
        "LOAD-B",
        "ORDER-INV-1",
        "BROKER-ORDER-9",
        "1HGCM82633A004352",
        "1M8GDM9AXKP042788",
      ])
    );
    expect(result.map((row) => row.invoiceId)).not.toContain("legacy-ignored");
  });
});

describe("buildBillingAuditPreview", () => {
  it("corroborates only across Gmail and bank while suppressing unrelated credits", () => {
    const sources: BillingAuditEvidenceSource[] = [
      source(),
      source({
        sourceId: "bank-statement-1",
        channel: "bank",
        statedTotalCents: 160_000,
        entries: [
          {
            entryId: "credit-matched",
            amountCents: 60_000,
            payerName: "Measured Broker",
            claimedReferences: ["00402845"],
          },
          {
            entryId: "credit-unrelated",
            amountCents: 100_000,
            payerName: null,
            claimedReferences: [],
          },
        ],
      }),
    ];

    const result = buildBillingAuditPreview(
      [invoice(), invoice({ invoiceId: "fin-untouched", references: ["OTHER"] })],
      sources,
      new Map([["MEASUREDBROKER", "customer-1"]])
    );

    expect(result.items).toHaveLength(2);
    expect(result.items.map((item) => item.result)).toEqual([
      "corroborated_candidate",
      "corroborated_candidate",
    ]);
    expect(result.items.every((item) => item.independentChannelCount === 2)).toBe(
      true
    );
    expect(result.sourceChecks.map((check) => check.integrity)).toEqual([
      "footed",
      "footed",
    ]);
    expect(result.totals).toMatchObject({
      evidenceEntryCount: 3,
      attributedEntryCount: 2,
      unattributedEntryCount: 1,
      candidateInvoiceCount: 1,
      candidateInvoiceCents: 60_000,
      noEvidenceInvoiceCount: 1,
    });
  });

  it("holds every line from a source whose entries do not foot", () => {
    const result = buildBillingAuditPreview(
      [invoice()],
      [source({ statedTotalCents: 61_000 })],
      new Map([["MEASUREDBROKER", "customer-1"]])
    );

    expect(result.sourceChecks[0]).toMatchObject({
      integrity: "total_mismatch",
      calculatedTotalCents: 60_000,
      statedTotalCents: 61_000,
    });
    expect(result.items[0]).toMatchObject({
      result: "source_total_mismatch",
      reasonCode: "source_entries_do_not_foot_to_stated_total",
      invoice: { invoiceId: "fin-1" },
    });
    expect(result.totals.candidateInvoiceCount).toBe(0);
    expect(result.totals.reviewCount).toBe(1);
  });

  it("never calls a source footed while one of its amounts is missing", () => {
    const result = buildBillingAuditPreview(
      [invoice()],
      [
        source({
          statedTotalCents: 60_000,
          entries: [
            ...source().entries,
            {
              entryId: "unknown-line",
              amountCents: null,
              payerName: null,
              claimedReferences: [],
            },
          ],
        }),
      ],
      new Map([["MEASUREDBROKER", "customer-1"]])
    );

    expect(result.sourceChecks[0].integrity).toBe("partial");
  });

  it("separates missing, mismatched, ambiguous, already-paid, and unknown evidence", () => {
    const invoices = [
      invoice(),
      invoice({ invoiceId: "dup-1", references: ["DUPLICATE"] }),
      invoice({ invoiceId: "dup-2", references: ["DUPLICATE"] }),
      invoice({
        invoiceId: "paid-1",
        status: "Paid",
        references: ["PAID-REF"],
      }),
      invoice({ invoiceId: "never-mentioned", references: ["NO-EVIDENCE"] }),
    ];
    const result = buildBillingAuditPreview(invoices, [
      source({
        coverage: "partial_source",
        statedTotalCents: null,
        entries: [
          {
            entryId: "missing-amount",
            amountCents: null,
            payerName: "Measured Broker",
            claimedReferences: ["00402845"],
          },
          {
            entryId: "short-payment",
            amountCents: 55_000,
            payerName: "Measured Broker",
            claimedReferences: ["00402845"],
          },
          {
            entryId: "duplicate-ref",
            amountCents: 60_000,
            payerName: "Measured Broker",
            claimedReferences: ["DUPLICATE"],
          },
          {
            entryId: "paid-ref",
            amountCents: 60_000,
            payerName: "Measured Broker",
            claimedReferences: ["PAID-REF"],
          },
          {
            entryId: "unknown-ref",
            amountCents: 60_000,
            payerName: "Measured Broker",
            claimedReferences: ["UNKNOWN-REF"],
          },
        ],
      }),
    ], new Map([["MEASUREDBROKER", "customer-1"]]));

    expect(result.items.map((item) => item.result)).toEqual([
      "amount_missing",
      "amount_mismatch",
      "ambiguous_reference",
      "already_paid",
      "unmatched_reference",
    ]);
    expect(result.items[1]).toMatchObject({
      deltaCents: -5_000,
      deltaFormatted: "-$50.00",
    });
    expect(result.totals).toMatchObject({
      reviewCount: 3,
      unmatchedCount: 1,
      alreadyPaidCount: 1,
      noEvidenceInvoiceCount: 1,
    });
  });

  it("holds missing, unknown, and disagreeing payer identities", () => {
    const result = buildBillingAuditPreview(
      [invoice()],
      [
        source({
          coverage: "partial_source",
          statedTotalCents: null,
          entries: [
            {
              entryId: "payer-missing",
              amountCents: 60_000,
              payerName: null,
              claimedReferences: ["00402845"],
            },
            {
              entryId: "payer-unresolved",
              amountCents: 60_000,
              payerName: "Unknown Payer",
              claimedReferences: ["00402845"],
            },
            {
              entryId: "payer-mismatch",
              amountCents: 60_000,
              payerName: "Different Broker",
              claimedReferences: ["00402845"],
            },
          ],
        }),
      ],
      new Map([
        ["MEASUREDBROKER", "customer-1"],
        ["DIFFERENTBROKER", "customer-2"],
      ])
    );

    expect(result.items.map((item) => item.result)).toEqual([
      "payer_missing",
      "payer_unresolved",
      "payer_mismatch",
    ]);
    expect(result.totals).toMatchObject({
      candidateInvoiceCount: 0,
      reviewCount: 3,
    });
  });
});
