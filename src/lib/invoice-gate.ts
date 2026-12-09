/**
 * ACC-2 invoice-document gate.
 *
 * ZERO-server-import by design: the server invoice authority and the client
 * Billing table both use these exact predicates and labels (C-8/C-18). Keep
 * storage/Prisma knowledge out of this module; callers project their rows into
 * InvoiceDocumentFacts first.
 */

export const INVOICE_DOC_CODES = [
  "rate-con",
  "signed-bol",
  "pod",
  "inspection-complete",
] as const;

export type InvoiceDocCode = (typeof INVOICE_DOC_CODES)[number];

export const INVOICE_DOC_LABELS: Readonly<Record<InvoiceDocCode, string>> = {
  "rate-con": "rate confirmation",
  "signed-bol": "signed BOL",
  pod: "proof of delivery",
  "inspection-complete": "completed inspection",
};

/** Per-tenant setting used when a new Customer is created. */
export const INVOICE_DEFAULT_REQUIRED_DOCS_KEY = "invoice.defaultRequiredDocs";

const INVOICE_DOC_SET = new Set<string>(INVOICE_DOC_CODES);

export function isInvoiceDocCode(value: string): value is InvoiceDocCode {
  return INVOICE_DOC_SET.has(value);
}

/**
 * Parse an OrgConfig JSON value. Invalid/corrupt config falls back to the
 * schema's empty default rather than making customer creation unavailable.
 * The Customer API remains strict: its zod boundary rejects unknown codes.
 */
export function parseDefaultRequiredInvoiceDocs(raw: string | null | undefined): InvoiceDocCode[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.every((value) => typeof value === "string" && isInvoiceDocCode(value))) {
      return [];
    }
    return [...new Set(parsed)];
  } catch {
    return [];
  }
}

/**
 * Shape the Contact Book write without erasing the org default. A new-contact
 * form starts with no server setting loaded, so its untouched empty checkbox
 * list means "inherit", not "explicitly opt out". Once the user changes the
 * list, an empty array is intentional and must survive. Existing customers
 * always write their current explicit policy.
 */
export function invoiceRequiredDocsWrite(
  requiredInvoiceDocs: readonly InvoiceDocCode[],
  options: { isNew: boolean; touched: boolean }
): { requiredInvoiceDocs?: InvoiceDocCode[] } {
  if (options.isNew && !options.touched) return {};
  return { requiredInvoiceDocs: [...requiredInvoiceDocs] };
}

/** Stable, vocabulary-ordered difference used by both client and server. */
export function missingInvoiceDocs(
  required: readonly string[] | null | undefined,
  present: readonly string[] | null | undefined
): InvoiceDocCode[] {
  const presentSet = new Set((present ?? []).filter(isInvoiceDocCode));
  const requiredSet = new Set((required ?? []).filter(isInvoiceDocCode));
  return INVOICE_DOC_CODES.filter((code) => requiredSet.has(code) && !presentSet.has(code));
}

export function missingInvoiceDocsMessage(missing: readonly InvoiceDocCode[]): string {
  if (missing.length === 0) return "";
  const labels = missing.map((code) => INVOICE_DOC_LABELS[code]);
  const joined = labels.length === 1
    ? labels[0]
    : labels.length === 2
      ? `${labels[0]} and ${labels[1]}`
      : `${labels.slice(0, -1).join(", ")}, and ${labels.at(-1)}`;
  return `Missing ${joined}`;
}

/**
 * Storage-independent facts projected from a Load. The distinctions matter:
 * a completed status proves the inspection workflow sealed, POD requires the
 * consignee's delivery signature, and a signed BOL requires all three parties'
 * signatures across pickup + delivery.
 */
export interface InvoiceDocumentFacts {
  hasRateConfirmation: boolean;
  inspectionCompleted: boolean;
  hasConsigneeDeliverySignature: boolean;
  hasFullySignedBol: boolean;
}

/** Minimal DB/read-model projection accepted by both server call sites. */
export interface InvoiceDocumentEvidence {
  /** Server-derived from actual reviewed external files, never a driver answer. */
  reviewedExternalDocumentCodes?: readonly string[];
  id?: string;
  cargoInspectionPolicy?: unknown;
  vin?: string | null;
  assignedVehicles?: readonly { id: string; rawVin?: string | null; normalizedVin?: string | null }[];
  sourceDocumentKey?: string | null;
  documents?: readonly { id?: string; kind?: string | null; externalInspectionEvidence?: unknown }[] | null;
  inspections?: readonly {
    status?: string | null;
    pickupSignedAt?: Date | string | null;
    deliverySignedAt?: Date | string | null;
    consignorSignatureKey?: string | null;
    pickupDriverSignatureKey?: string | null;
    consigneeSignatureKey?: string | null;
  }[] | null;
}

export function invoiceDocumentFacts(evidence: InvoiceDocumentEvidence): InvoiceDocumentFacts {
  const inspections = evidence.inspections ?? [];
  const external = evidence.reviewedExternalDocumentCodes ?? [];
  return {
    hasRateConfirmation:
      Boolean(evidence.sourceDocumentKey) ||
      (evidence.documents ?? []).some((document) => document.kind === "ratecon"),
    inspectionCompleted: external.includes("inspection-complete") || inspections.some((inspection) => inspection.status === "Completed"),
    hasConsigneeDeliverySignature: external.includes("pod") || inspections.some(
      (inspection) =>
        inspection.status === "Completed" &&
        Boolean(inspection.deliverySignedAt) &&
        Boolean(inspection.consigneeSignatureKey)
    ),
    hasFullySignedBol: external.includes("signed-bol") || inspections.some(
      (inspection) =>
        inspection.status === "Completed" &&
        Boolean(inspection.pickupSignedAt) &&
        Boolean(inspection.deliverySignedAt) &&
        Boolean(inspection.consignorSignatureKey) &&
        Boolean(inspection.pickupDriverSignatureKey) &&
        Boolean(inspection.consigneeSignatureKey)
    ),
  };
}

export function presentInvoiceDocs(facts: InvoiceDocumentFacts): InvoiceDocCode[] {
  const present: InvoiceDocCode[] = [];
  if (facts.hasRateConfirmation) present.push("rate-con");
  if (facts.hasFullySignedBol) present.push("signed-bol");
  if (facts.hasConsigneeDeliverySignature) present.push("pod");
  if (facts.inspectionCompleted) present.push("inspection-complete");
  return present;
}

/** Shape shared by GET /api/loads and the Billing client. */
export interface InvoiceDocumentEligibility {
  required: InvoiceDocCode[];
  present: InvoiceDocCode[];
}
