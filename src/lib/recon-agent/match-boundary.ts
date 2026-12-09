/**
 * Payment-evidence gather + live-match boundary.
 *
 * This module owns only tenant-scoped reads and the pure matcher. Keeping it
 * separate from run/proposal orchestration lets money handlers re-derive a
 * match inside their transaction without importing the Inbox producer graph.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import { withOrg } from "@/lib/with-org";
import {
  assessEvidenceDate,
  rawExtractHasImplausibleDate,
} from "@/lib/recon-agent/date-plausibility";
import {
  matchEvidence,
  type EvidenceForMatch,
  type LoadCandidate,
  type MatchResult,
} from "@/lib/recon-agent/match";
import {
  caseInsensitiveRefFilter,
  expandRawRefCandidates,
  isVinShape,
  normalizePayerName,
  normalizeRef,
} from "@/lib/recon-agent/normalize";
import { suggestPayerCustomer } from "@/lib/recon-agent/payer-alias-resolve";
import { loadPayerResolution } from "@/lib/recon-agent/payer-alias-store";
import { invoiceFaceValueCents } from "@/lib/money";

export async function computeMatches(
  orgId: string,
  evidenceIds: string[]
): Promise<MatchResult[]> {
  return withOrg(orgId, (tx) => computeMatchesInTx(tx, orgId, evidenceIds));
}

/** The caller-supplied-transaction form used at the money decision boundary. */
export async function computeMatchesInTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  evidenceIds: string[]
): Promise<MatchResult[]> {
  const evidence = await tx.paymentEvidence.findMany({
    where: { orgId, id: { in: evidenceIds } },
    select: {
      id: true,
      payerLabel: true,
      claimedRef: true,
      normalizedRef: true,
      amountCents: true,
      evidenceDate: true,
      createdAt: true,
      rawExtract: true,
    },
  });
  if (evidence.length === 0) return [];

  // Stored normalization is intake audit history. Matching always re-derives
  // through today's rules so an improved normalizer also heals older rows.
  const matchKeyOf = new Map<string, string>();
  for (const row of evidence) {
    matchKeyOf.set(row.id, normalizeRef(row.claimedRef) || row.normalizedRef);
  }

  const { byNameKey: customerByNameKey, customers } = await loadPayerResolution(tx, orgId);
  const refKeys = new Set(evidence.map((row) => matchKeyOf.get(row.id)!).filter(Boolean));
  const rawCandidateRefs = new Set<string>();
  const vinRefs = new Set<string>();
  for (const key of refKeys) {
    if (isVinShape(key)) {
      vinRefs.add(key);
      rawCandidateRefs.add(key);
      continue;
    }
    for (const candidate of expandRawRefCandidates(key)) rawCandidateRefs.add(candidate);
  }

  const refOr: Prisma.LoadWhereInput[] = [];
  if (rawCandidateRefs.size > 0) {
    refOr.push({ loadNumber: caseInsensitiveRefFilter(rawCandidateRefs) });
    refOr.push({
      order: { is: { externalOrderId: caseInsensitiveRefFilter(rawCandidateRefs) } },
    });
  }
  if (vinRefs.size > 0) {
    refOr.push({ vin: { in: [...vinRefs], mode: "insensitive" } });
    refOr.push({
      order: {
        is: {
          vehicles: {
            some: { normalizedVin: { in: [...vinRefs] }, voidedAt: null },
          },
        },
      },
    });
  }

  const loads =
    refOr.length > 0
      ? await tx.load.findMany({
          where: {
            orgId,
            paymentMethod: "BILL",
            status: { not: "Cancelled" }, // prisma-not-ok: Load.status is NOT NULL
            OR: refOr,
            financials: { isNot: null },
          },
          select: {
            loadNumber: true,
            vin: true,
            customerId: true,
            customerName: true,
            financials: {
              select: {
                id: true,
                grossRate: true,
                invoiceStatus: true,
                paidDate: true,
                paidAmountCents: true,
                writeOffCents: true,
                invoiceAccessorialCents: true,
              },
            },
            customer: { select: { quickPayFeePercent: true } },
            order: {
              select: {
                externalOrderId: true,
                vehicles: {
                  // prisma-not-ok: normalizedVin is nullable; only concrete VINs can match evidence.
                  where: { voidedAt: null, normalizedVin: { not: null } },
                  select: { normalizedVin: true },
                },
              },
            },
          },
        })
      : [];

  const candidatesByRef = new Map<string, LoadCandidate[]>();
  const addCandidate = (
    key: string,
    load: (typeof loads)[number],
    matchedVin?: string
  ): void => {
    if (!load.financials) return;
    const candidates = candidatesByRef.get(key) ?? [];
    if (candidates.some((candidate) => candidate.financialsId === load.financials!.id)) {
      return;
    }
    candidates.push({
      financialsId: load.financials.id,
      loadNumber: load.order?.externalOrderId ?? load.loadNumber,
      vin: matchedVin ?? load.vin,
      customerId: load.customerId,
      customerName: load.customerName,
      grossRateCents: invoiceFaceValueCents(
        load.financials.grossRate,
        load.financials.invoiceAccessorialCents,
      ),
      invoiceStatus: load.financials.invoiceStatus,
      paidDate: load.financials.paidDate?.toISOString() ?? null,
      paidAmountCents: load.financials.paidAmountCents,
      writeOffCents: load.financials.writeOffCents,
      quickPayFeePercent: load.customer?.quickPayFeePercent ?? null,
    });
    candidatesByRef.set(key, candidates);
  };

  for (const load of loads) {
    if (!load.financials) continue;
    const loadKey = normalizeRef(load.order?.externalOrderId ?? load.loadNumber);
    if (loadKey !== "" && refKeys.has(loadKey)) addCandidate(loadKey, load);
    const vinKey = load.vin?.trim().toUpperCase() ?? "";
    if (vinKey !== "" && vinRefs.has(vinKey)) addCandidate(vinKey, load);
    for (const vehicle of load.order?.vehicles ?? []) {
      const vehicleVin = vehicle.normalizedVin ?? "";
      if (vehicleVin !== "" && vinRefs.has(vehicleVin)) {
        addCandidate(vehicleVin, load, vehicleVin);
      }
    }
  }

  return evidence.map((row) => {
    const matchKey = matchKeyOf.get(row.id)!;
    const forMatch: EvidenceForMatch = {
      evidenceId: row.id,
      payerLabel: row.payerLabel,
      customerId: customerByNameKey.get(normalizePayerName(row.payerLabel)) ?? null,
      claimedRef: row.claimedRef,
      normalizedRef: matchKey,
      amountCents: row.amountCents,
      amountUnverified: readAmountUnverified(row.rawExtract),
      injectionSuspicious: readInjectionSuspicious(row.rawExtract),
      emailAuthDowngrade: readEmailAuthDowngrade(row.rawExtract),
      dateImplausible:
        rawExtractHasImplausibleDate(row.rawExtract) ||
        assessEvidenceDate(row.evidenceDate, row.createdAt)?.status === "implausible",
    };
    const result = matchEvidence(forMatch, candidatesByRef.get(matchKey) ?? []);
    if (forMatch.customerId == null && result.signals.payer === "unresolved") {
      const suggestion = suggestPayerCustomer(row.payerLabel, customers);
      if (suggestion) return { ...result, payerSuggestion: suggestion };
    }
    return result;
  });
}

export function readAmountUnverified(
  rawExtract: Prisma.JsonValue | null | undefined
): boolean {
  if (rawExtract == null || typeof rawExtract !== "object" || Array.isArray(rawExtract)) {
    return false;
  }
  return (rawExtract as { amountUnverified?: unknown }).amountUnverified === true;
}

export function readInjectionSuspicious(
  rawExtract: Prisma.JsonValue | null | undefined
): boolean {
  if (rawExtract == null || typeof rawExtract !== "object" || Array.isArray(rawExtract)) {
    return false;
  }
  const flags = (rawExtract as { injectionFlags?: unknown }).injectionFlags;
  return Array.isArray(flags) && flags.length > 0;
}

export function readEmailAuthDowngrade(
  rawExtract: Prisma.JsonValue | null | undefined
): boolean {
  if (rawExtract == null || typeof rawExtract !== "object" || Array.isArray(rawExtract)) {
    return false;
  }
  const auth = (rawExtract as { emailAuth?: unknown }).emailAuth;
  if (auth == null || typeof auth !== "object" || Array.isArray(auth)) return false;
  return (auth as { downgrade?: unknown }).downgrade === true;
}
