/**
 * Dunning Reply Agent — R2 deterministic classification → proposal decision.
 *
 * PURE + client-safe (ZERO server imports — no db/with-org/reply-parse; it takes an
 * already-computed ParsedReply as data). This is the C-2 guard: the LLM's output only
 * ever SELECTS among fixed branches here — it can never inject an actionType, text, or
 * an action of its own. The confidence threshold and the kind→actionType mapping live
 * in CODE, not in the model. Extracted from inbound.ts so the ingest module stays
 * under the LOC ceiling and this decision logic is unit-testable in isolation.
 *
 * Note: the ParsedReply TYPE is imported from reply-parse.ts as a `type` only, which
 * erases at compile time — this file pulls in NONE of reply-parse's server-only runtime
 * (server-only, fetch, observe), so it remains a zero-server-import module.
 */
import type { ParsedReply, ParsedReplyKind } from "@/lib/ar-agent/reply-parse";

/**
 * Minimum confidence for a parsed kind to steer the proposal off the generic
 * "reply-review" path. Below this (or an un-mappable kind, or no customer
 * correlation, or a null parse) the reply stays a raw review card — the same
 * fail-open floor R1 always used. Enforced HERE, in code (C-2): the classifier
 * suggests, but the threshold + the actionType are decided server-side.
 */
export const PARSE_CONFIDENCE_THRESHOLD = 0.6;

/**
 * The kinds that (above threshold + when correlated to a customer) map to a
 * SPECIFIC reply actionType. Everything else — question / wrong_contact / other,
 * low confidence, an uncorrelated reply, or a null parse — falls to "reply-review".
 * R3 wires the approval behavior behind each of these actionTypes; R2 only files
 * the correctly-typed proposal (no status change, no ladder effect, no send).
 */
const KIND_TO_ACTION: Partial<Record<ParsedReplyKind, string>> = {
  promise_to_pay: "reply-promise",
  claims_paid: "reply-claims-paid",
  dispute: "reply-dispute",
};

/** The reply fields written onto BrokerReply.parsed* + folded into the proposal. */
export interface ReplyDecision {
  actionType: string;
  parsedKind: string | null;
  parsedConfidence: number | null;
  /** ISO date-only string, or null. */
  parsedPromisedDate: string | null;
  /** A short DETERMINISTIC suffix appended to the proposal reasoning (no model
   *  prose — only the enum kind + the extracted date). Empty when unclassified. */
  reasoningSuffix: string;
}

/**
 * Decide the proposal actionType + the parsed fields from a (nullable) classification
 * and whether the reply is correlated to a customer. PURE + deterministic — the LLM's
 * output only ever selects among fixed branches here; it can never inject text or an
 * action of its own (C-2: the mapping + thresholds live in code, not in the model).
 *
 * A specific reply actionType requires ALL of: a non-null parse, a confidence at/above
 * the threshold, a kind in KIND_TO_ACTION, AND a correlated customer (an uncorrelated
 * reply has no broker to act on, so it stays human-triage regardless of the kind).
 * Otherwise → "reply-review", with the parsed fields still STAMPED when we have them
 * (so a low-confidence or uncorrelated classification is still recorded for later),
 * but the reasoning suffix only added when the kind actually steered the actionType.
 */
export function decideReplyProposal(parsed: ParsedReply | null, correlatedCustomer: boolean): ReplyDecision {
  // No usable classification → pure R1 raw-review card, all parse fields null.
  if (!parsed) {
    return {
      actionType: "reply-review",
      parsedKind: null,
      parsedConfidence: null,
      parsedPromisedDate: null,
      reasoningSuffix: "",
    };
  }

  // We always RECORD what the classifier saw (kind/confidence/date), even when it
  // doesn't clear the bar to steer the actionType — a later reviewer (or R3) can see it.
  const parsedKind = parsed.kind;
  const parsedConfidence = parsed.confidence;
  const parsedPromisedDate = parsed.promisedDate;

  const mapped = KIND_TO_ACTION[parsed.kind];
  const clears =
    mapped !== undefined && parsed.confidence >= PARSE_CONFIDENCE_THRESHOLD && correlatedCustomer;

  if (!clears) {
    return {
      actionType: "reply-review",
      parsedKind,
      parsedConfidence,
      parsedPromisedDate,
      reasoningSuffix: "",
    };
  }

  return {
    actionType: mapped,
    parsedKind,
    parsedConfidence,
    parsedPromisedDate,
    reasoningSuffix: reasoningSuffixFor(parsed.kind, parsed.confidence, parsed.promisedDate),
  };
}

/** The deterministic reasoning suffix — enum label + optional extracted date +
 *  confidence. The ONLY model-derived value that reaches a proposal is the date
 *  string; the phrasing is fixed here, never taken from the model. */
function reasoningSuffixFor(kind: ParsedReplyKind, confidence: number, promisedDate: string | null): string {
  const conf = confidence.toFixed(2);
  switch (kind) {
    case "promise_to_pay":
      return promisedDate
        ? ` Parsed: promise to pay by ${promisedDate} (confidence ${conf}).`
        : ` Parsed: promise to pay, no date given (confidence ${conf}).`;
    case "claims_paid":
      return ` Parsed: broker claims already paid (confidence ${conf}).`;
    case "dispute":
      return ` Parsed: broker disputes the balance (confidence ${conf}).`;
    default:
      return "";
  }
}
