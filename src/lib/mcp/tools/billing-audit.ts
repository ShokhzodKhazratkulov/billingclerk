import { z } from "zod";
import {
  buildBillingAuditPreview,
  canonicalBillingAuditInvoices,
  type BillingAuditEvidenceSource,
} from "@/lib/mcp/billing-audit-preview";
import {
  mcpDeepLink,
  wrapUntrustedContent,
} from "@/lib/mcp/envelope";
import {
  defineMcpTool,
  MCP_LIST_TOTALS_INSTRUCTION,
} from "@/lib/mcp/tool-definition";

const MAX_SOURCE_COUNT = 20;
const MAX_ENTRY_COUNT = 100;
const MAX_CENTS = 2_147_483_647;
const opaqueId = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:@/+=-]*$/u);
const claimedReference = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9#*:/._ -]+$/u);
const PAYER_NAME_PATTERN = /^[\p{L}\p{N}&'().,#*:/_+@ -]+$/u;
const payerName = z
  .string()
  .trim()
  .min(1)
  .max(160)
  // Keep Unicode validation at the execution boundary without serializing a
  // `\p{...}` pattern into tools/list. The live ChatGPT connector omitted this
  // tool while the MCP SDK accepted it and loaded all ten simpler schemas, so
  // the public discovery schema must stay portable across those consumers.
  .refine((value) => PAYER_NAME_PATTERN.test(value), {
    message: "Payer name contains unsupported characters",
  });
const isoDate = z.iso.date();
const occurredOn = z
  .string()
  .trim()
  .length(10)
  // Zod's ISO-date schema serializes a `format` plus a long generated pattern.
  // Keep the exact calendar-date check at execution time so MCP discovery only
  // needs the portable string-length contract.
  .refine((value) => isoDate.safeParse(value).success, {
    message: "Date must be a valid ISO calendar date",
  });
const cents = z.number().int().min(0).max(MAX_CENTS);

/** Correlation IDs are data, not prose. Re-validate the closed identifier
 * grammar at the output boundary so clients receive the exact connector key
 * without allowing instructions or markup through that field. */
function validatedOpaqueId(value: string): string {
  return opaqueId.parse(value);
}

const entrySchema = z
  .object({
    entryId: opaqueId,
    amountCents: cents.nullable(),
    payerName: payerName.nullable(),
    currency: z.literal("USD"),
    claimedReferences: z.array(claimedReference).max(5).default([]),
    occurredOn: occurredOn.optional(),
  })
  .strict();

const sourceSchema = z
  .object({
    sourceId: opaqueId,
    channel: z.enum(["gmail", "bank"]),
    coverage: z.enum([
      "complete_source",
      "partial_source",
      "single_record",
    ]),
    statedTotalCents: cents.nullable().default(null),
    entries: z.array(entrySchema).min(1).max(MAX_ENTRY_COUNT),
  })
  .strict()
  .superRefine((source, context) => {
    const entryIds = new Set<string>();
    for (const [index, entry] of source.entries.entries()) {
      if (entryIds.has(entry.entryId)) {
        context.addIssue({
          code: "custom",
          path: ["entries", index, "entryId"],
          message: "entryId must be unique within a source",
        });
      }
      entryIds.add(entry.entryId);
    }
  });

export const BILLING_AUDIT_INPUT_SCHEMA = z
  .object({
    sources: z.array(sourceSchema).min(1).max(MAX_SOURCE_COUNT),
  })
  .strict()
  .superRefine(({ sources }, context) => {
    const sourceIds = new Set<string>();
    let entryCount = 0;
    for (const [index, source] of sources.entries()) {
      if (sourceIds.has(source.sourceId)) {
        context.addIssue({
          code: "custom",
          path: ["sources", index, "sourceId"],
          message: "sourceId must be unique",
        });
      }
      sourceIds.add(source.sourceId);
      entryCount += source.entries.length;
    }
    if (entryCount > MAX_ENTRY_COUNT) {
      context.addIssue({
        code: "custom",
        path: ["sources"],
        message: `At most ${MAX_ENTRY_COUNT} evidence entries may be audited at once`,
      });
    }
  });

export const BILLING_AUDIT_OUTPUT_ALLOWLIST = [
  "items.entryId",
  "items.sourceId",
  "items.channel",
  "items.sourceIntegrity",
  "items.result",
  "items.reasonCode",
  "items.claimedReferences",
  "items.occurredOn",
  "items.amountKnown",
  "items.amountCents",
  "items.amountFormatted",
  "items.deltaCents",
  "items.deltaFormatted",
  "items.independentChannelCount",
  "items.invoice.invoiceId",
  "items.invoice.basis",
  "items.invoice.status",
  "items.invoice.grossCents",
  "items.invoice.grossFormatted",
  "items.invoice.invoiceNumber",
  "items.invoice.brokerName",
  "items.invoice.loadIds",
  "items.invoice.loadNumbers",
  "items.invoice.deepLink",
  "sourceChecks.sourceId",
  "sourceChecks.channel",
  "sourceChecks.coverage",
  "sourceChecks.integrity",
  "sourceChecks.entryCount",
  "sourceChecks.calculatedTotalCents",
  "sourceChecks.calculatedTotalFormatted",
  "sourceChecks.statedTotalKnown",
  "sourceChecks.statedTotalCents",
  "sourceChecks.statedTotalFormatted",
  "coverage.scope",
  "coverage.bookingAuthorized",
  "coverage.noEvidenceMeaning",
  "returned",
  "totalCount",
  "truncated",
  "totals.sourceCount",
  "totals.evidenceEntryCount",
  "totals.attributedEntryCount",
  "totals.unattributedEntryCount",
  "totals.exactCandidateCount",
  "totals.corroboratedCandidateCount",
  "totals.candidateInvoiceCount",
  "totals.candidateInvoiceCents",
  "totals.candidateInvoiceFormatted",
  "totals.reviewCount",
  "totals.unmatchedCount",
  "totals.alreadyPaidCount",
  "totals.openInvoiceCount",
  "totals.noEvidenceInvoiceCount",
  "asOf",
  "deepLink",
] as const;

type BillingAuditInput = z.output<typeof BILLING_AUDIT_INPUT_SCHEMA>;

/** Store coverage counts in AuditLog, never external bank/Gmail identifiers or money. */
export function billingAuditAuditInput(input: BillingAuditInput) {
  return {
    sourceCount: input.sources.length,
    evidenceEntryCount: input.sources.reduce(
      (count, source) => count + source.entries.length,
      0
    ),
    channels: [...new Set(input.sources.map((source) => source.channel))].sort(),
    completeSourceCount: input.sources.filter(
      (source) => source.coverage === "complete_source"
    ).length,
    sourcesWithStatedTotalCount: input.sources.filter(
      (source) => source.statedTotalCents !== null
    ).length,
  };
}

export function createPreviewBillingAuditTool() {
  return defineMcpTool({
    name: "preview_billing_audit",
    title: "Preview a Billing audit",
    kind: "list",
    description:
      `Reconcile structured Gmail and bank evidence against the complete active BILL invoice book without writing evidence or money. Submit at most ${MAX_ENTRY_COUNT} entries per call; use additional calls for remaining sources, and label chunks partial_source rather than claiming complete coverage. Each attributed entry must include the payer name actually present in the source, or null when absent; Haulspan checks it against the invoice customer and learned payer aliases. Pass every credit/line from a source when claiming complete coverage so its stated total can be cross-footed. Entries without a load, order, invoice, or VIN reference count only toward source footing and never become Billing findings. Results are candidates, not verified provenance or authorization to post a payment. ${MCP_LIST_TOTALS_INSTRUCTION}`,
    inputSchema: BILLING_AUDIT_INPUT_SCHEMA,
    outputAllowlist: BILLING_AUDIT_OUTPUT_ALLOWLIST,
    auditAction: "mcp.preview_billing_audit",
    minRole: ["owner", "admin", "accountant"],
    acceptsFreeText: false,
    auditInput: billingAuditAuditInput,
    handler: async ({ sources }, context) => {
      const asOf = new Date();
      const deepLink = mcpDeepLink("/billing");
      return context.read(
        async ({ db, orgId, payerCustomerByKey }) => {
          const payerResolution = await payerCustomerByKey();
          const loads = await db.load.findMany({
            where: {
              orgId,
              paymentMethod: "BILL",
              // prisma-not-ok: Load.status is required; excluding NULL is impossible.
              status: { not: "Cancelled" },
            },
            orderBy: [{ id: "asc" }],
            select: {
              id: true,
              loadNumber: true,
              vin: true,
              customerId: true,
              customerName: true,
              financials: {
                select: {
                  id: true,
                  grossRate: true,
                  invoiceAccessorialCents: true,
                  invoiceStatus: true,
                  invoiceNumber: true,
                },
              },
              order: {
                select: {
                  externalOrderId: true,
                  customerId: true,
                  customerName: true,
                  financials: {
                    select: {
                      id: true,
                      grossRate: true,
                      invoiceAccessorialCents: true,
                      invoiceStatus: true,
                      invoiceNumber: true,
                    },
                  },
                  vehicles: {
                    where: { voidedAt: null },
                    select: { normalizedVin: true },
                  },
                },
              },
            },
          });
          const invoices = canonicalBillingAuditInvoices(loads);
          const preview = buildBillingAuditPreview(
            invoices,
            sources as BillingAuditEvidenceSource[],
            payerResolution
          );

          const items = preview.items.map((item) => ({
            ...item,
            entryId: validatedOpaqueId(item.entryId),
            sourceId: validatedOpaqueId(item.sourceId),
            claimedReferences: item.claimedReferences.map(wrapUntrustedContent),
            ...(item.invoice
              ? {
                  invoice: {
                    ...item.invoice,
                    invoiceNumber:
                      item.invoice.invoiceNumber === null
                        ? null
                        : wrapUntrustedContent(item.invoice.invoiceNumber),
                    brokerName: wrapUntrustedContent(item.invoice.brokerName),
                    loadNumbers:
                      item.invoice.loadNumbers.map(wrapUntrustedContent),
                    deepLink: mcpDeepLink(
                      `/billing?load=${encodeURIComponent(
                        item.invoice.primaryLoadId
                      )}`
                    ),
                  },
                }
              : {}),
          }));

          return {
            items,
            sourceChecks: preview.sourceChecks.map((check) => ({
              ...check,
              sourceId: validatedOpaqueId(check.sourceId),
            })),
            coverage: {
              scope: "submitted_evidence_against_complete_active_bill_invoice_book",
              bookingAuthorized: false,
              noEvidenceMeaning:
                "No submitted source named this invoice; this does not prove the invoice is unpaid.",
            },
            returned: items.length,
            totalCount: items.length,
            truncated: false,
            totals: preview.totals,
            asOf: asOf.toISOString(),
            deepLink,
          };
        },
        { entityType: "Financials" }
      );
    },
  });
}
