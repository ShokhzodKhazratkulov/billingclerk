import { sanitizeModelText } from "@/lib/ai/sanitize-model-text";
import {
  INBOX_ACTIONS,
  inboxActionAppliesToKind,
} from "@/lib/inbox/actions/catalog";
import {
  INBOX_ATTENTION_VERDICTS,
  INBOX_INTELLIGENCE_CONFIDENCE,
  type InboxAttentionVerdict,
  type InboxIntelligenceConfidence,
} from "@/lib/inbox/intelligence-contract";

export interface InboxIntelligenceActionCandidate {
  id: string;
  label: string;
  mutatesMoney: boolean;
}

/** Structured, bounded facts allowed into an enrichment checkpoint/prompt. */
export interface InboxIntelligenceContext {
  itemId: string;
  version: number;
  sourceFingerprint: string;
  proposalHash: string | null;
  kind: string;
  sourceAgent: string;
  state: string;
  priorityTier: string;
  exposureCents: number | null;
  exposureBasis: string;
  ageDays: number;
  reopenedCount: number;
  blocked: boolean;
  businessDueInDays: number | null;
  slaDueInDays: number | null;
  signals: Readonly<Record<string, string>>;
  /** Exact server-resolved records available to substantiate this card. */
  sourceKinds: readonly ("billing" | "email" | "document")[];
  candidateActions: readonly InboxIntelligenceActionCandidate[];
}

export interface RawInboxJudgment {
  attention?: unknown;
  summary?: unknown;
  whyNow?: unknown;
  recommendedActionId?: unknown;
  confidence?: unknown;
}

export interface ValidatedInboxJudgment {
  attention: InboxAttentionVerdict;
  summary: string;
  whyNow: string;
  recommendedActionId: string | null;
  confidence: InboxIntelligenceConfidence;
}

/** Catalog candidates are context, never authorization. Live allowed-actions
 * still decides whether the UI may draw the recommendation. */
export function intelligenceActionCandidates(
  kind: string,
  state: string
): InboxIntelligenceActionCandidate[] {
  const candidates: InboxIntelligenceActionCandidate[] = [];
  for (const action of INBOX_ACTIONS) {
    if (!inboxActionAppliesToKind(action, kind)) continue;
    if (!(action.fromStates as readonly string[]).includes(state)) continue;
    candidates.push({ id: action.id, label: action.label, mutatesMoney: action.mutatesMoney });
  }
  return candidates;
}

/** Validate and sanitize the model output. Unknown actions are dropped; no
 * model-supplied args or automation permission exists in this contract. */
export function validateInboxJudgment(
  raw: RawInboxJudgment,
  context: InboxIntelligenceContext
): ValidatedInboxJudgment | null {
  const summary = sanitizeModelText(raw.summary, 160);
  const whyNow = sanitizeModelText(raw.whyNow, 220);
  if (summary.length === 0 || whyNow.length === 0) return null;

  const attention = (INBOX_ATTENTION_VERDICTS as readonly unknown[]).includes(raw.attention)
    ? (raw.attention as InboxAttentionVerdict)
    : "review";
  const confidence = (INBOX_INTELLIGENCE_CONFIDENCE as readonly unknown[]).includes(raw.confidence)
    ? (raw.confidence as InboxIntelligenceConfidence)
    : "low";

  const recommendedActionId =
    typeof raw.recommendedActionId === "string" &&
    context.candidateActions.some((candidate) => candidate.id === raw.recommendedActionId)
      ? raw.recommendedActionId
      : null;

  // An amount and plausible prose are not provenance. Without even one exact,
  // tenant-verified Billing/Gmail/document record, the model may not create an
  // urgent or high-confidence decision-shaped recommendation.
  if (context.sourceKinds.length === 0) {
    return {
      attention: "review",
      summary: "No verified source record is attached.",
      whyNow: "Open a verified Billing load, Gmail message, or document before taking action.",
      recommendedActionId: null,
      confidence: "low",
    };
  }

  // A model may explain that an item deserves review, but it may not call a
  // priced/Now/Pipeline item passive. This changes only the displayed verdict;
  // rank and visibility are outside the judgment contract entirely.
  const protectedAttention =
    attention === "watch" &&
    (context.exposureCents !== null ||
      context.priorityTier === "Now" ||
      context.priorityTier === "Pipeline")
      ? "review"
      : attention;

  return {
    attention: protectedAttention,
    summary,
    whyNow,
    recommendedActionId,
    confidence,
  };
}
