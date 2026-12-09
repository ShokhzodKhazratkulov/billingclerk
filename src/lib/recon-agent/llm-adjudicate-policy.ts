/**
 * Pure policy for reconciliation AI suggestions. This module is client-safe: it owns
 * only deterministic types, candidate scoring, text sanitization, and validation.
 */
import { amountWithinFeeTolerance } from "@/lib/recon-agent/fee";
import { isVinShape, normalizeRef } from "@/lib/recon-agent/normalize";
import { sanitizeModelText } from "@/lib/ai/sanitize-model-text";

export { sanitizeModelText } from "@/lib/ai/sanitize-model-text";

/** The generous amount window used only by the deterministic candidate pre-filter. */
const CANDIDATE_AMOUNT_WINDOW = 0.4;

/** Cap the reasoning text we store/render (plain text, sanitized). */
const MAX_REASONING_CHARS = 300;
/** Cap the transformNoticed note similarly. */
const MAX_TRANSFORM_CHARS = 160;

/** Recency window (days) that makes a load a plausible candidate on recency alone. */
const RECENCY_DAYS = 120;

/** The stored, validated AI suggestion, added to a reconciliation card payload. */
export interface AiSuggestion {
  /** The suggested load number, always one of the presented candidates. */
  loadNumber: string;
  confidence: "high" | "medium" | "low";
  /** Plain text, <= MAX_REASONING_CHARS, newline/markdown/control-char stripped. */
  reasoning: string;
  /** A short note on any ref transform the model noticed, or null. */
  transformNoticed: string | null;
  /** Deterministic validation verdicts the UI shows beside the suggestion. */
  validated: { amountOk: boolean; payerOk: boolean };
}

/** One org load, pre-filtered as a plausible candidate for a piece of evidence. */
export interface Candidate {
  loadNumber: string;
  normalizedLoadNumber: string;
  grossRateCents: number;
  customerId: string | null;
  customerName: string;
  vin: string | null;
  invoiceStatus: string;
  paidDate: string | null;
  quickPayFeePercent: number | null;
}

/** The evidence facts the adjudicator reasons over for one open, unresolved row. */
export interface EvidenceForAdjudicate {
  evidenceId: string;
  payerLabel: string;
  customerId: string | null;
  claimedRef: string;
  normalizedRef: string;
  amountCents: number | null;
  cardId: string;
  cardPayload: string;
}

/** The raw, unvalidated model row before deterministic policy checks. */
export interface RawSuggestion {
  suggestedLoadNumber?: unknown;
  confidence?: unknown;
  reasoning?: unknown;
  transformNoticed?: unknown;
}

/**
 * Sanitize model-produced free text for storage and plain-text rendering. Invisible and
 * bidirectional format characters are removed, ASCII controls become word boundaries,
 * markdown/HTML structural characters are stripped, and the result is length-capped.
 */
/**
 * Score one evidence row against one load using loose deterministic signals. Returns
 * null when no signal makes the load plausible enough to present to the model.
 */
export function scoreCandidate(
  ev: EvidenceForAdjudicate,
  load: Candidate,
  payerCustomerId: string | null,
): number | null {
  let score = 0;
  let anySignal = false;

  const evKey = ev.normalizedRef || normalizeRef(ev.claimedRef);
  const loadKey = load.normalizedLoadNumber;

  if (evKey !== "" && loadKey !== "") {
    if (evKey === loadKey) {
      score += 5;
      anySignal = true;
    } else if (loadKey.includes(evKey) || evKey.includes(loadKey)) {
      score += 4;
      anySignal = true;
    } else if (isEditAdjacent(evKey, loadKey)) {
      score += 3;
      anySignal = true;
    }
  }

  if (isVinShape(evKey) && load.vin != null && load.vin.trim().toUpperCase() === evKey) {
    score += 5;
    anySignal = true;
  }

  if (ev.amountCents != null && load.grossRateCents > 0) {
    const lo = load.grossRateCents * (1 - CANDIDATE_AMOUNT_WINDOW);
    const hi = load.grossRateCents * (1 + CANDIDATE_AMOUNT_WINDOW);
    if (ev.amountCents >= lo && ev.amountCents <= hi) {
      score += 2;
      anySignal = true;
    }
  }

  if (payerCustomerId != null && load.customerId != null && payerCustomerId === load.customerId) {
    score += 2;
    anySignal = true;
  }

  if (load.paidDate != null) {
    const ageMs = Date.now() - new Date(load.paidDate).getTime();
    if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= RECENCY_DAYS * 86_400_000) {
      score += 1;
      anySignal = true;
    }
  }

  return anySignal ? score : null;
}

/** True when two strings are equal or exactly one insert, delete, or substitution apart. */
export function isEditAdjacent(a: string, b: string): boolean {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  if (la === lb) {
    let diffs = 0;
    for (let i = 0; i < la; i++) {
      if (a[i] !== b[i]) {
        diffs += 1;
        if (diffs > 1) return false;
      }
    }
    return diffs === 1;
  }

  const shorter = la < lb ? a : b;
  const longer = la < lb ? b : a;
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i += 1;
      j += 1;
    } else {
      if (skipped) return false;
      skipped = true;
      j += 1;
    }
  }
  return true;
}

/** Coerce model confidence into the stored enum; unexpected values become low. */
export function normalizeConfidence(value: unknown): AiSuggestion["confidence"] {
  return value === "high" || value === "medium" ? value : "low";
}

/** Cap model confidence at the level supported by deterministic amount and payer checks. */
export function capConfidence(
  model: AiSuggestion["confidence"],
  amountOk: boolean,
  payerOk: boolean,
): AiSuggestion["confidence"] {
  const ceiling: AiSuggestion["confidence"] =
    amountOk && payerOk ? "high" : amountOk || payerOk ? "medium" : "low";
  const rank = { low: 0, medium: 1, high: 2 } as const;
  return rank[model] <= rank[ceiling] ? model : ceiling;
}

/** Validate an untrusted model suggestion into the display-only stored shape. */
export function validateSuggestion(
  raw: RawSuggestion,
  ev: EvidenceForAdjudicate,
  candidates: Candidate[],
  payerCustomerId: string | null,
): AiSuggestion | null {
  const suggested =
    typeof raw.suggestedLoadNumber === "string" ? raw.suggestedLoadNumber.trim() : null;
  if (suggested == null || suggested === "") return null;

  const match = candidates.find((candidate) => candidate.loadNumber === suggested);
  if (match == null) return null;

  const amountOk =
    ev.amountCents != null &&
    amountWithinFeeTolerance(
      ev.amountCents,
      match.grossRateCents,
      match.quickPayFeePercent,
    );
  const payerOk =
    payerCustomerId != null && match.customerId != null && payerCustomerId === match.customerId;

  const confidence = capConfidence(normalizeConfidence(raw.confidence), amountOk, payerOk);
  const reasoning = sanitizeModelText(raw.reasoning, MAX_REASONING_CHARS);
  if (reasoning === "") return null;
  const transformNoticed = sanitizeModelText(raw.transformNoticed, MAX_TRANSFORM_CHARS) || null;

  return {
    loadNumber: match.loadNumber,
    confidence,
    reasoning,
    transformNoticed,
    validated: { amountOk, payerOk },
  };
}
