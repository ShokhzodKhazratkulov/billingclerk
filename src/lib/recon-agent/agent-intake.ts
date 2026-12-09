/**
 * AI fallback for a collected email that deterministic payment readers could not understand.
 * It classifies the email and may suggest a candidate Billing record for human review.
 *
 * MONEY BOUNDARY: this module never creates PaymentEvidence. A booked rate is not proof that a
 * payment occurred. Only a source document reader may extract a source-stated amount into the
 * deterministic matching path. A model-selected candidate is advisory context only.
 *
 * Durable Gmail API ingestion requests retryable provider failures.
 * Durable official-Gmail ingestion opts into strict mode so transient reasoning/DB failures throw,
 * leave its ledger Failed, and cannot advance the Gmail history cursor.
 * SERVER-ONLY (C-8): db + reason.ts (OpenRouter).
 */
import "server-only";
import type { ParsedMail } from "mailparser";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { invoiceFaceValueCents } from "@/lib/money";
import {
  normalizeRef,
  isVinShape,
  expandRawRefCandidates,
  caseInsensitiveRefFilter,
} from "@/lib/recon-agent/normalize";
import { reasonRemittance, MAX_CANDIDATES, type ReasonCandidate } from "@/lib/recon-agent/reason";
import { stripQuotedReply } from "@/lib/recon-agent/quoted-reply";

/** The flag: when set (any non-empty value), the poller routes extraction through the agent. */
export function isReconAgentEnabled(): boolean {
  return Boolean(process.env.RECON_AGENT_ENABLED?.trim());
}

export interface AgentIntakeResult {
  status: "processed" | "unavailable";
  reviewRecommended: boolean;
  reason: string;
  matchedLoadNumber?: string | null;
}

export interface AgentIntakeOptions {
  failureMode?: "fail-soft" | "throw";
  /** Complete untrusted source text assembled by the Gmail collector. When
   * present this includes native attachment text and bounded Gemini
   * transcriptions; the reasoner still fences it as untrusted data. */
  untrustedText?: string;
}

export class AgentIntakeUnavailableError extends Error {
  constructor(message = "Recon agent intake was unavailable") {
    super(message);
    this.name = "AgentIntakeUnavailableError";
  }
}

/** The sender's own email text for the reasoner (subject + body). Untrusted — reason.ts fences it.
 *  Quoted-reply blocks are cut with the SAME stripQuotedReply the adapter body path uses: a reply
 *  quoting OUR dunning email otherwise hands the agent our own "- Load X: $450.00" lines, and
 *  buildCandidates would seed candidates from exactly the loads our dunning named. */
function emailText(mail: ParsedMail): string {
  return `Subject: ${mail.subject ?? ""}\n${stripQuotedReply(mail.text ?? "")}`;
}

/** ref/VIN tokens an email cites, to fetch candidate loads (6-11 digit ids + 17-char VINs). Pure. */
function refTokens(text: string): string[] {
  const nums = text.match(/\b\d{6,11}\b/g) ?? [];
  const vins = text.match(/\b[A-HJ-NPR-Z0-9]{17}\b/g) ?? [];
  return [...new Set([...nums, ...vins].map((t) => t.toUpperCase()))].slice(0, 30);
}

/** Build candidate loads for an email — SAME join the live matcher uses (BILL, not Cancelled, by
 *  loadNumber OR case-insensitive VIN). Read-only, inside the caller's RLS-scoped tx. Returns both
 *  the ReasonCandidate list (for the agent) AND a byId map (for reading the picked load's facts). */
async function buildCandidates(
  tx: Parameters<Parameters<typeof withOrg>[1]>[0],
  text: string
): Promise<{ candidates: ReasonCandidate[]; byId: Map<string, { loadNumber: string | null }> }> {
  const tokens = refTokens(text);
  const byId = new Map<string, { loadNumber: string | null }>();
  if (tokens.length === 0) return { candidates: [], byId };
  const loadNumbers = new Set<string>();
  const vins = new Set<string>();
  for (const t of tokens) {
    const key = normalizeRef(t);
    if (key === "") continue;
    // expandRawRefCandidates covers the bare key, the Manheim/Syngin "10"-pad, AND the
    // zero-padded stored forms (audit 2026-08-03 — see normalize.ts's docstring).
    for (const c of expandRawRefCandidates(key)) loadNumbers.add(c);
    if (isVinShape(key)) vins.add(key);
  }
  const or: Array<Record<string, unknown>> = [];
  // Canonical refs are uppercase, but legacy/imported order ids are not normalized
  // on write. This is only a prefilter; the deterministic matcher re-confirms keys.
  if (loadNumbers.size) or.push({ loadNumber: caseInsensitiveRefFilter(loadNumbers) });
  if (vins.size) or.push({ vin: { in: [...vins], mode: "insensitive" } });
  if (loadNumbers.size) {
    or.push({
      order: { is: { externalOrderId: caseInsensitiveRefFilter(loadNumbers) } },
    });
  }
  if (vins.size) or.push({ order: { is: { vehicles: { some: { normalizedVin: { in: [...vins] }, voidedAt: null } } } } });
  if (or.length === 0) return { candidates: [], byId };

  const loads = await tx.load.findMany({
    // prisma-not-ok: Load.status is NOT NULL (@default "Pending") — no NULL rows to drop
    where: { paymentMethod: "BILL", status: { not: "Cancelled" }, OR: or, financials: { isNot: null } },
    select: {
      loadNumber: true,
      vin: true,
      customerName: true,
      financials: { select: { id: true, grossRate: true, invoiceAccessorialCents: true, invoiceStatus: true } },
      order: { select: { externalOrderId: true, vehicles: { where: { voidedAt: null }, select: { normalizedVin: true } } } },
    },
    take: MAX_CANDIDATES,
  });
  const candidates: ReasonCandidate[] = [];
  for (const l of loads) {
    if (!l.financials) continue;
    const orderId = l.order?.externalOrderId ?? l.loadNumber;
    const matchedVin = l.order?.vehicles.find((vehicle) => vehicle.normalizedVin && vins.has(vehicle.normalizedVin))?.normalizedVin;
    candidates.push({
      financialsId: l.financials.id,
      loadNumber: orderId,
      vin: matchedVin ?? l.vin,
      customerName: l.customerName,
      grossCents: invoiceFaceValueCents(
        l.financials.grossRate,
        l.financials.invoiceAccessorialCents,
      ),
      invoiceStatus: l.financials.invoiceStatus,
    });
    byId.set(l.financials.id, { loadNumber: orderId });
  }
  return { candidates, byId };
}

/**
 * Run AI classification on ONE email. The return value is advisory: the caller may create a
 * source-linked review card, but must never turn it into payment evidence or a money mutation.
 */
export async function agentIntakeEmail(
  orgId: string,
  mail: ParsedMail,
  _sourceDocumentId: string | null,
  options: AgentIntakeOptions = {}
): Promise<AgentIntakeResult> {
  try {
    const text = options.untrustedText ?? emailText(mail);

    return await withOrg(orgId, async (tx) => {
      const { candidates, byId } = await buildCandidates(tx, text);
      const decision = await reasonRemittance(text, candidates);
      if (decision.status === "unavailable") {
        throw new AgentIntakeUnavailableError(
          "Recon reasoning provider or output was unavailable"
        );
      }

      if (!decision.isRemittance) {
        return {
          status: "processed",
          reviewRecommended: false,
          reason: `Not a payment: ${decision.reasoning.slice(0, 160)}`,
        };
      }
      if (!decision.matchedFinancialsId) {
        return {
          status: "processed",
          reviewRecommended: true,
          reason:
            `AI found a possible incoming payment but could not connect it to a Billing record. ` +
            `${decision.reasoning.slice(0, 220)}`,
        };
      }

      // A selected candidate is a navigation suggestion only. It is never converted into source
      // facts, PaymentEvidence, or a payment-state proposal.
      const load = byId.get(decision.matchedFinancialsId);
      if (!load) {
        // Shouldn't happen (reason.ts already rejects a non-candidate id), but guard anyway.
        return {
          status: "processed",
          reviewRecommended: true,
          reason: "AI found a possible incoming payment, but its suggested Billing record is no longer available.",
        };
      }
      return {
        status: "processed",
        reviewRecommended: true,
        reason:
          `AI found a possible incoming payment and suggests Billing record ${load.loadNumber ?? "(no reference)"}. ` +
          `Confirm the amount and payer against the original email before taking action. ` +
          `${decision.reasoning.slice(0, 180)}`,
        matchedLoadNumber: load.loadNumber,
      };
    });
  } catch (e) {
    captureError(e, { scope: "recon-agent.agent-intake", extra: { orgId } });
    if (options.failureMode === "throw") {
      throw e instanceof AgentIntakeUnavailableError
        ? e
        : new AgentIntakeUnavailableError(
            "Recon agent intake failed before reaching a terminal decision"
          );
    }
    return {
      status: "unavailable",
      reviewRecommended: false,
      reason: "Payment classification was unavailable.",
    };
  }
}
