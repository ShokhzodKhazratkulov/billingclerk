import { formatUSD, invoiceFaceValueCents } from "@/lib/money";
import { normalizePayerName, normalizeRef } from "@/lib/recon-agent/normalize";
export type BillingAuditChannel = "gmail" | "bank";
export type BillingAuditCoverage =
  | "complete_source"
  | "partial_source"
  | "single_record";
export type BillingAuditSourceIntegrity =
  | "footed"
  | "partial"
  | "total_not_provided"
  | "total_mismatch";
export type BillingAuditMatchResult =
  | "corroborated_candidate"
  | "exact_candidate"
  | "amount_mismatch"
  | "amount_missing"
  | "payer_missing"
  | "payer_unresolved"
  | "payer_mismatch"
  | "already_paid"
  | "ambiguous_reference"
  | "unmatched_reference"
  | "source_total_mismatch";

export interface BillingAuditEvidenceEntry {
  entryId: string;
  amountCents: number | null;
  payerName: string | null;
  claimedReferences: readonly string[];
  occurredOn?: string;
}

export interface BillingAuditEvidenceSource {
  sourceId: string;
  channel: BillingAuditChannel;
  coverage: BillingAuditCoverage;
  statedTotalCents: number | null;
  entries: readonly BillingAuditEvidenceEntry[];
}

export interface BillingAuditLoadRecord {
  id: string;
  loadNumber: string | null;
  vin: string | null;
  customerId: string | null;
  customerName: string;
  financials: {
    id: string;
    grossRate: number;
    invoiceAccessorialCents?: number | null;
    invoiceStatus: string;
    invoiceNumber: string | null;
  } | null;
  order: {
    externalOrderId: string | null;
    customerId: string | null;
    customerName: string;
    financials: {
      id: string;
      grossRate: number;
      invoiceAccessorialCents?: number | null;
      invoiceStatus: string;
      invoiceNumber: string | null;
    } | null;
    vehicles: readonly { normalizedVin: string | null }[];
  } | null;
}

export interface BillingAuditInvoice {
  invoiceId: string;
  basis: "load" | "order";
  status: string;
  grossCents: number;
  invoiceNumber: string | null;
  customerId: string | null;
  brokerName: string;
  primaryLoadId: string;
  loadIds: readonly string[];
  loadNumbers: readonly string[];
  references: readonly string[];
}

interface MutableInvoice {
  invoiceId: string;
  basis: "load" | "order";
  status: string;
  grossCents: number;
  invoiceNumber: string | null;
  customerId: string | null;
  brokerName: string;
  loadIds: Set<string>;
  loadNumbers: Set<string>;
  references: Set<string>;
}

function addReference(target: Set<string>, raw: string | null | undefined) {
  if (typeof raw !== "string") return;
  const trimmed = raw.trim();
  if (trimmed.length > 0) target.add(trimmed);
}

/**
 * Collapse P6 split-load rows onto their one Order invoice while retaining
 * every load/order/VIN reference a remittance or bank addendum may name.
 * Legacy loads keep their load-scoped Financials row. Order money always wins,
 * matching get_load_packet and the Billing UI's canonical-money precedence.
 */
export function canonicalBillingAuditInvoices(
  loads: readonly BillingAuditLoadRecord[]
): BillingAuditInvoice[] {
  const grouped = new Map<string, MutableInvoice>();

  for (const load of loads) {
    const canonical = load.order?.financials ?? load.financials;
    if (!canonical) continue;
    if (!Number.isSafeInteger(canonical.grossRate) ||
        !Number.isSafeInteger(canonical.invoiceAccessorialCents ?? 0)) {
      throw new Error(
        `Billing audit invoice ${canonical.id} has non-integer money`
      );
    }

    const basis = load.order?.financials ? "order" : "load";
    const customerId = load.order?.financials
      ? load.order.customerId
      : load.customerId;
    const brokerName = load.order?.financials
      ? load.order.customerName
      : load.customerName;
    const key = `${basis}:${canonical.id}`;
    let invoice = grouped.get(key);
    if (!invoice) {
      invoice = {
        invoiceId: canonical.id,
        basis,
        status: canonical.invoiceStatus,
        grossCents: invoiceFaceValueCents(canonical.grossRate, canonical.invoiceAccessorialCents ?? 0),
        invoiceNumber: canonical.invoiceNumber,
        customerId,
        brokerName,
        loadIds: new Set(),
        loadNumbers: new Set(),
        references: new Set(),
      };
      grouped.set(key, invoice);
    } else if (invoice.customerId !== customerId) {
      // A grouped invoice with conflicting customer ownership is unsafe to
      // payer-confirm. Keep the invoice visible but force it into review.
      invoice.customerId = null;
    }

    invoice.loadIds.add(load.id);
    if (load.loadNumber) invoice.loadNumbers.add(load.loadNumber);
    addReference(invoice.references, load.loadNumber);
    addReference(invoice.references, load.vin);
    addReference(invoice.references, canonical.invoiceNumber);
    addReference(invoice.references, load.order?.externalOrderId);
    for (const vehicle of load.order?.vehicles ?? []) {
      addReference(invoice.references, vehicle.normalizedVin);
    }
  }

  return [...grouped.values()]
    .map((invoice) => {
      const loadIds = [...invoice.loadIds].sort();
      return {
        invoiceId: invoice.invoiceId,
        basis: invoice.basis,
        status: invoice.status,
        grossCents: invoice.grossCents,
        invoiceNumber: invoice.invoiceNumber,
        customerId: invoice.customerId,
        brokerName: invoice.brokerName,
        primaryLoadId: loadIds[0],
        loadIds,
        loadNumbers: [...invoice.loadNumbers].sort(),
        references: [...invoice.references].sort(),
      };
    })
    .sort((left, right) => left.invoiceId.localeCompare(right.invoiceId));
}

export interface BillingAuditSourceCheck {
  sourceId: string;
  channel: BillingAuditChannel;
  coverage: BillingAuditCoverage;
  integrity: BillingAuditSourceIntegrity;
  entryCount: number;
  calculatedTotalCents: number;
  calculatedTotalFormatted: string;
  statedTotalKnown: boolean;
  statedTotalCents?: number;
  statedTotalFormatted?: string;
}

export interface BillingAuditMatchedInvoice {
  invoiceId: string;
  basis: "load" | "order";
  status: string;
  grossCents: number;
  grossFormatted: string;
  invoiceNumber: string | null;
  brokerName: string;
  primaryLoadId: string;
  loadIds: readonly string[];
  loadNumbers: readonly string[];
}

export interface BillingAuditPreviewItem {
  entryId: string;
  sourceId: string;
  channel: BillingAuditChannel;
  sourceIntegrity: BillingAuditSourceIntegrity;
  result: BillingAuditMatchResult;
  reasonCode: string;
  claimedReferences: readonly string[];
  occurredOn: string | null;
  amountKnown: boolean;
  amountCents?: number;
  amountFormatted?: string;
  deltaCents?: number;
  deltaFormatted?: string;
  independentChannelCount: number;
  invoice?: BillingAuditMatchedInvoice;
}

export interface BillingAuditPreviewTotals {
  sourceCount: number;
  evidenceEntryCount: number;
  attributedEntryCount: number;
  unattributedEntryCount: number;
  exactCandidateCount: number;
  corroboratedCandidateCount: number;
  candidateInvoiceCount: number;
  candidateInvoiceCents: number;
  candidateInvoiceFormatted: string;
  reviewCount: number;
  unmatchedCount: number;
  alreadyPaidCount: number;
  openInvoiceCount: number;
  noEvidenceInvoiceCount: number;
}

export interface BillingAuditPreview {
  items: BillingAuditPreviewItem[];
  sourceChecks: BillingAuditSourceCheck[];
  totals: BillingAuditPreviewTotals;
}

function sumKnownAmounts(entries: readonly BillingAuditEvidenceEntry[]): number {
  const total = entries.reduce(
    (sum, entry) => sum + (entry.amountCents ?? 0),
    0
  );
  if (!Number.isSafeInteger(total)) {
    throw new Error("Billing audit evidence total exceeds safe integer cents");
  }
  return total;
}

function checkSource(
  source: BillingAuditEvidenceSource
): BillingAuditSourceCheck {
  const calculatedTotalCents = sumKnownAmounts(source.entries);
  const hasMissingAmount = source.entries.some(
    (entry) => entry.amountCents === null
  );
  const integrity: BillingAuditSourceIntegrity =
    source.statedTotalCents !== null &&
    source.statedTotalCents !== calculatedTotalCents
      ? "total_mismatch"
      : hasMissingAmount
        ? "partial"
      : source.coverage !== "complete_source"
        ? "partial"
        : source.statedTotalCents === null
          ? "total_not_provided"
          : "footed";

  return {
    sourceId: source.sourceId,
    channel: source.channel,
    coverage: source.coverage,
    integrity,
    entryCount: source.entries.length,
    calculatedTotalCents,
    calculatedTotalFormatted: formatUSD(calculatedTotalCents),
    statedTotalKnown: source.statedTotalCents !== null,
    ...(source.statedTotalCents === null
      ? {}
      : {
          statedTotalCents: source.statedTotalCents,
          statedTotalFormatted: formatUSD(source.statedTotalCents),
        }),
  };
}

function matchedInvoice(invoice: BillingAuditInvoice): BillingAuditMatchedInvoice {
  return {
    invoiceId: invoice.invoiceId,
    basis: invoice.basis,
    status: invoice.status,
    grossCents: invoice.grossCents,
    grossFormatted: formatUSD(invoice.grossCents),
    invoiceNumber: invoice.invoiceNumber,
    brokerName: invoice.brokerName,
    primaryLoadId: invoice.primaryLoadId,
    loadIds: invoice.loadIds,
    loadNumbers: invoice.loadNumbers,
  };
}

function uniqueInvoiceCents(
  ids: Iterable<string>,
  invoiceById: ReadonlyMap<string, BillingAuditInvoice>
): number {
  let total = 0;
  for (const id of new Set(ids)) {
    total += invoiceById.get(id)?.grossCents ?? 0;
  }
  if (!Number.isSafeInteger(total)) {
    throw new Error("Billing audit invoice total exceeds safe integer cents");
  }
  return total;
}

interface PreliminaryItem extends BillingAuditPreviewItem {
  exactInvoiceId?: string;
}

/**
 * Reconcile every submitted source line against the whole canonical invoice
 * book. This function never writes and never treats external connector output
 * as verified provenance. It only returns deterministic candidates and holds.
 */
export function buildBillingAuditPreview(
  invoices: readonly BillingAuditInvoice[],
  sources: readonly BillingAuditEvidenceSource[],
  payerCustomerByKey: ReadonlyMap<string, string>
): BillingAuditPreview {
  const invoiceById = new Map(
    invoices.map((invoice) => [invoice.invoiceId, invoice] as const)
  );
  const invoicesByRef = new Map<string, BillingAuditInvoice[]>();
  for (const invoice of invoices) {
    for (const raw of invoice.references) {
      const ref = normalizeRef(raw);
      if (!ref) continue;
      const matches = invoicesByRef.get(ref) ?? [];
      if (!matches.some((candidate) => candidate.invoiceId === invoice.invoiceId)) {
        matches.push(invoice);
      }
      invoicesByRef.set(ref, matches);
    }
  }

  const sourceChecks = sources.map(checkSource);
  const checkBySource = new Map(
    sourceChecks.map((check) => [check.sourceId, check] as const)
  );
  const touchedOpenInvoices = new Set<string>();
  const preliminary: PreliminaryItem[] = [];
  let unattributedEntryCount = 0;

  for (const source of sources) {
    const sourceCheck = checkBySource.get(source.sourceId);
    if (!sourceCheck) throw new Error("Billing audit lost a source check");

    for (const entry of source.entries) {
      const normalizedRefs = [
        ...new Set(entry.claimedReferences.map(normalizeRef).filter(Boolean)),
      ];
      if (normalizedRefs.length === 0) {
        unattributedEntryCount += 1;
        continue;
      }

      const candidates = new Map<string, BillingAuditInvoice>();
      for (const ref of normalizedRefs) {
        for (const candidate of invoicesByRef.get(ref) ?? []) {
          candidates.set(candidate.invoiceId, candidate);
        }
      }
      for (const candidate of candidates.values()) {
        if (candidate.status !== "Paid") touchedOpenInvoices.add(candidate.invoiceId);
      }

      const base: Omit<PreliminaryItem, "result" | "reasonCode"> = {
        entryId: entry.entryId,
        sourceId: source.sourceId,
        channel: source.channel,
        sourceIntegrity: sourceCheck.integrity,
        claimedReferences: [...entry.claimedReferences],
        occurredOn: entry.occurredOn ?? null,
        amountKnown: entry.amountCents !== null,
        ...(entry.amountCents === null
          ? {}
          : {
              amountCents: entry.amountCents,
              amountFormatted: formatUSD(entry.amountCents),
            }),
        independentChannelCount: 0,
      };

      if (sourceCheck.integrity === "total_mismatch") {
        const sole = candidates.size === 1 ? [...candidates.values()][0] : null;
        preliminary.push({
          ...base,
          result: "source_total_mismatch",
          reasonCode: "source_entries_do_not_foot_to_stated_total",
          ...(sole ? { invoice: matchedInvoice(sole) } : {}),
        });
        continue;
      }
      if (candidates.size === 0) {
        preliminary.push({
          ...base,
          result: "unmatched_reference",
          reasonCode: "claimed_reference_not_found_in_haulspan",
        });
        continue;
      }
      if (candidates.size > 1) {
        preliminary.push({
          ...base,
          result: "ambiguous_reference",
          reasonCode: "claimed_reference_matches_multiple_invoices",
        });
        continue;
      }

      const invoice = [...candidates.values()][0];
      const invoiceShape = matchedInvoice(invoice);
      if (invoice.status === "Paid") {
        preliminary.push({
          ...base,
          result: "already_paid",
          reasonCode: "haulspan_invoice_is_already_paid",
          invoice: invoiceShape,
        });
        continue;
      }
      if (entry.payerName === null) {
        preliminary.push({
          ...base,
          result: "payer_missing",
          reasonCode: "source_names_invoice_but_no_payer",
          invoice: invoiceShape,
        });
        continue;
      }

      const payerKey = normalizePayerName(entry.payerName);
      const resolvedCustomerId = payerCustomerByKey.get(payerKey);
      if (invoice.customerId === null) {
        preliminary.push({
          ...base,
          result: "payer_unresolved",
          reasonCode: "haulspan_invoice_has_no_resolvable_customer",
          invoice: invoiceShape,
        });
        continue;
      }
      if (!resolvedCustomerId) {
        preliminary.push({
          ...base,
          result: "payer_unresolved",
          reasonCode: "source_payer_not_resolved_in_haulspan",
          invoice: invoiceShape,
        });
        continue;
      }
      if (resolvedCustomerId !== invoice.customerId) {
        preliminary.push({
          ...base,
          result: "payer_mismatch",
          reasonCode: "source_payer_differs_from_invoice_customer",
          invoice: invoiceShape,
        });
        continue;
      }
      if (entry.amountCents === null) {
        preliminary.push({
          ...base,
          result: "amount_missing",
          reasonCode: "source_names_invoice_but_no_amount",
          invoice: invoiceShape,
        });
        continue;
      }

      const deltaCents = entry.amountCents - invoice.grossCents;
      if (!Number.isSafeInteger(deltaCents)) {
        throw new Error("Billing audit delta exceeds safe integer cents");
      }
      if (deltaCents !== 0) {
        preliminary.push({
          ...base,
          result: "amount_mismatch",
          reasonCode: "source_amount_differs_from_invoice_gross",
          deltaCents,
          deltaFormatted: formatUSD(deltaCents),
          invoice: invoiceShape,
        });
        continue;
      }

      preliminary.push({
        ...base,
        result: "exact_candidate",
        reasonCode: "one_channel_names_invoice_and_matches_amount",
        deltaCents,
        deltaFormatted: formatUSD(deltaCents),
        invoice: invoiceShape,
        exactInvoiceId: invoice.invoiceId,
      });
    }
  }

  const exactChannelsByInvoice = new Map<string, Set<BillingAuditChannel>>();
  for (const item of preliminary) {
    if (!item.exactInvoiceId) continue;
    const channels = exactChannelsByInvoice.get(item.exactInvoiceId) ?? new Set();
    channels.add(item.channel);
    exactChannelsByInvoice.set(item.exactInvoiceId, channels);
  }
  const items: BillingAuditPreviewItem[] = preliminary.map((item) => {
    const { exactInvoiceId, ...safeItem } = item;
    if (!exactInvoiceId) return safeItem;
    const independentChannelCount =
      exactChannelsByInvoice.get(exactInvoiceId)?.size ?? 1;
    return independentChannelCount >= 2
      ? {
          ...safeItem,
          result: "corroborated_candidate",
          reasonCode: "gmail_and_bank_name_invoice_and_match_amount",
          independentChannelCount,
        }
      : { ...safeItem, independentChannelCount };
  });

  const openInvoiceIds = invoices
    .filter((invoice) => invoice.status !== "Paid")
    .map((invoice) => invoice.invoiceId);
  const noEvidenceInvoiceIds = openInvoiceIds.filter(
    (id) => !touchedOpenInvoices.has(id)
  );
  const candidateInvoiceIds = items.flatMap((item) =>
    item.result === "exact_candidate" ||
    item.result === "corroborated_candidate"
      ? [item.invoice?.invoiceId ?? ""]
      : []
  ).filter(Boolean);
  const candidateInvoiceCents = uniqueInvoiceCents(
    candidateInvoiceIds,
    invoiceById
  );
  return {
    items,
    sourceChecks,
    totals: {
      sourceCount: sources.length,
      evidenceEntryCount: sources.reduce(
        (count, source) => count + source.entries.length,
        0
      ),
      attributedEntryCount: items.length,
      unattributedEntryCount,
      exactCandidateCount: items.filter(
        (item) => item.result === "exact_candidate"
      ).length,
      corroboratedCandidateCount: items.filter(
        (item) => item.result === "corroborated_candidate"
      ).length,
      candidateInvoiceCount: new Set(candidateInvoiceIds).size,
      candidateInvoiceCents,
      candidateInvoiceFormatted: formatUSD(candidateInvoiceCents),
      reviewCount: items.filter((item) =>
        [
          "amount_mismatch",
          "amount_missing",
          "payer_missing",
          "payer_unresolved",
          "payer_mismatch",
          "ambiguous_reference",
          "source_total_mismatch",
        ].includes(item.result)
      ).length,
      unmatchedCount: items.filter(
        (item) => item.result === "unmatched_reference"
      ).length,
      alreadyPaidCount: items.filter(
        (item) => item.result === "already_paid"
      ).length,
      openInvoiceCount: openInvoiceIds.length,
      noEvidenceInvoiceCount: noEvidenceInvoiceIds.length,
    },
  };
}
