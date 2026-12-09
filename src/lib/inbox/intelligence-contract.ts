/**
 * Client-safe wire contract for the Inbox intelligence enrichment.
 *
 * The model may explain and recommend; it never changes priority, visibility,
 * item state, action arguments, or money. Those omissions are deliberate API
 * boundaries, not fields waiting to be added later.
 */
export const INBOX_INTELLIGENCE_PROMPT_VERSION = "inbox-card-judgment-v2";
export const INBOX_ATTENTION_VERDICTS = ["act_now", "review", "watch"] as const;
export const INBOX_INTELLIGENCE_CONFIDENCE = ["high", "medium", "low"] as const;

export type InboxAttentionVerdict = (typeof INBOX_ATTENTION_VERDICTS)[number];
export type InboxIntelligenceConfidence = (typeof INBOX_INTELLIGENCE_CONFIDENCE)[number];

export interface InboxIntelligence {
  attention: InboxAttentionVerdict;
  summary: string;
  whyNow: string;
  /** A catalog id validated on the server, or null. It is still not authority:
   * the list only returns it when `allowedActions` also contains it. */
  recommendedActionId: string | null;
  confidence: InboxIntelligenceConfidence;
  modelId: string;
  promptVersion: typeof INBOX_INTELLIGENCE_PROMPT_VERSION;
  generatedAt: string;
  forVersion: number;
  forFingerprint: string;
  forProposalHash: string | null;
}

export interface InboxIntelligenceEnvelope {
  aiJudgment?: unknown;
}

/** Strictly parse persisted enrichment. Malformed/stale JSON is absence, not a
 * partially trusted model claim. */
export function parseInboxIntelligence(value: unknown): InboxIntelligence | null {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (!(INBOX_ATTENTION_VERDICTS as readonly unknown[]).includes(raw.attention)) return null;
  if (!(INBOX_INTELLIGENCE_CONFIDENCE as readonly unknown[]).includes(raw.confidence)) return null;
  if (typeof raw.summary !== "string" || raw.summary.length === 0 || raw.summary.length > 160) return null;
  if (typeof raw.whyNow !== "string" || raw.whyNow.length === 0 || raw.whyNow.length > 220) return null;
  if (raw.recommendedActionId !== null && typeof raw.recommendedActionId !== "string") return null;
  if (typeof raw.modelId !== "string" || raw.modelId.length === 0 || raw.modelId.length > 200) return null;
  if (raw.promptVersion !== INBOX_INTELLIGENCE_PROMPT_VERSION) return null;
  if (typeof raw.generatedAt !== "string" || Number.isNaN(Date.parse(raw.generatedAt))) return null;
  if (!Number.isInteger(raw.forVersion) || (raw.forVersion as number) < 1) return null;
  if (typeof raw.forFingerprint !== "string" || raw.forFingerprint.length === 0) return null;
  if (raw.forProposalHash !== null && typeof raw.forProposalHash !== "string") return null;
  return raw as unknown as InboxIntelligence;
}

export function intelligenceFromProposedArgs(value: unknown): InboxIntelligence | null {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return null;
  return parseInboxIntelligence((value as InboxIntelligenceEnvelope).aiJudgment);
}

export function isCurrentInboxIntelligence(
  intelligence: InboxIntelligence | null,
  item: { version: number; sourceFingerprint: string; proposalHash: string | null }
): boolean {
  return (
    intelligence !== null &&
    intelligence.forVersion === item.version &&
    intelligence.forFingerprint === item.sourceFingerprint &&
    intelligence.forProposalHash === item.proposalHash
  );
}
