import "server-only";

import type { Prisma } from "@prisma/client";
import {
  OPENROUTER_DOCUMENT_MODEL,
  isOpenRouterDocumentConfigured,
  openRouterStructuredJson,
} from "@/lib/ai/openrouter";
import { dayNumberUTC, daysUntilDue } from "@/lib/date-utils";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";
import {
  INBOX_INTELLIGENCE_PROMPT_VERSION,
  intelligenceFromProposedArgs,
  isCurrentInboxIntelligence,
  type InboxIntelligence,
} from "./intelligence-contract";
import {
  intelligenceActionCandidates,
  validateInboxJudgment,
  type InboxIntelligenceContext,
  type ValidatedInboxJudgment,
} from "./intelligence-policy";
import { inboxSourceLinksForRows } from "./source-links";

export const INBOX_INTELLIGENCE_MODEL = OPENROUTER_DOCUMENT_MODEL;
export const INBOX_INTELLIGENCE_MAX_TARGETS = 4;
export const INBOX_INTELLIGENCE_TIMEOUT_MS = 8_000;

const OPEN_JUDGMENT_STATES = ["Open", "Escalated", "Blocked"] as const;
const ALLOWED_OUTCOMES = new Set([
  "exact",
  "amount-mismatch",
  "already-paid",
  "ambiguous",
  "unmatched",
]);
const ALLOWED_SIGNAL_VALUES = {
  ref: new Set(["matched", "none", "multiple"]),
  payer: new Set(["matched", "mismatch", "unresolved", "n/a"]),
  amount: new Set(["exact", "short", "over", "absent", "n/a"]),
} as const;

const JUDGMENT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    attention: { type: "string", enum: ["act_now", "review", "watch"] },
    summary: { type: "string", maxLength: 160 },
    whyNow: { type: "string", maxLength: 220 },
    recommendedActionId: {
      type: ["string", "null"],
      description: "Exactly one candidate action id, or null when no candidate is justified.",
    },
    confidence: { type: "string", enum: ["high", "medium", "low"] },
  },
  required: ["attention", "summary", "whyNow", "recommendedActionId", "confidence"],
  additionalProperties: false,
};

type IntelligenceCallResult =
  | { status: "completed"; judgment: ValidatedInboxJudgment }
  | { status: "unconfigured" }
  | { status: "failed" };

function recordOf(value: Prisma.JsonValue | null): Record<string, Prisma.JsonValue> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, Prisma.JsonValue>)
    : null;
}

function categorical(
  value: Prisma.JsonValue | undefined,
  allowed: ReadonlySet<string>
): string | null {
  return typeof value === "string" && allowed.has(value) ? value : null;
}

/** Extract a deliberately small vocabulary from producer JSON. The raw payload
 * remains evidence for the human; it never enters the model or checkpoint. */
export function structuredSignalsFromProposedArgs(
  value: Prisma.JsonValue | null
): Readonly<Record<string, string>> {
  const root = recordOf(value);
  if (!root) return {};
  const out: Record<string, string> = {};
  const outcome = categorical(root.outcome, ALLOWED_OUTCOMES);
  if (outcome !== null) out.outcome = outcome;

  const signals = recordOf(root.signals ?? null);
  if (signals) {
    for (const key of ["ref", "payer", "amount"] as const) {
      const safe = categorical(signals[key], ALLOWED_SIGNAL_VALUES[key]);
      if (safe !== null) out[`signal_${key}`] = safe;
    }
  }
  return out;
}

function modelFactsFor(context: InboxIntelligenceContext): Record<string, unknown> {
  return {
    state: context.state,
    priorityTier: context.priorityTier,
    exposureCents: context.exposureCents,
    ageDays: context.ageDays,
    businessDueInDays: context.businessDueInDays,
    slaDueInDays: context.slaDueInDays,
    signals: context.signals,
    sourceKinds: context.sourceKinds,
    candidateActionIds: context.candidateActions.map((action) => action.id),
  };
}

export function inboxIntelligenceEnabled(): boolean {
  return process.env.INBOX_INTELLIGENCE_ENABLED !== "off" && isOpenRouterDocumentConfigured();
}

/** Find top-ranked cards whose model judgment is absent or stale. Selection is
 * deterministic and bounded; it never changes queue rank or visibility. */
export async function findInboxIntelligenceTargetIds(
  orgId: string,
  limit = INBOX_INTELLIGENCE_MAX_TARGETS
): Promise<string[]> {
  const take = Math.min(Math.max(Math.trunc(limit), 1), INBOX_INTELLIGENCE_MAX_TARGETS);
  const rows = await withOrg(orgId, (tx) =>
    tx.inboxItem.findMany({
      where: { orgId, state: { in: [...OPEN_JUDGMENT_STATES] } },
      select: {
        id: true,
        version: true,
        sourceFingerprint: true,
        proposalHash: true,
        proposedArgs: true,
      },
      orderBy: [
        { priorityRank: "asc" },
        { exposureBand: "asc" },
        { exposureCents: "desc" },
        { priorityAt: "asc" },
        { id: "asc" },
      ],
      take: 100,
    })
  );
  return rows
    .filter((row) => {
      const current = intelligenceFromProposedArgs(row.proposedArgs);
      return !isCurrentInboxIntelligence(current, row);
    })
    .slice(0, take)
    .map((row) => row.id);
}

export async function deriveInboxIntelligenceContext(
  orgId: string,
  itemId: string,
  now: Date
): Promise<InboxIntelligenceContext | null> {
  const resolved = await withOrg(orgId, async (tx) => {
    const row = await tx.inboxItem.findFirst({
      where: { orgId, id: itemId, state: { in: [...OPEN_JUDGMENT_STATES] } },
      select: {
        id: true,
        version: true,
        sourceFingerprint: true,
        proposalHash: true,
        proposedArgs: true,
        kind: true,
        sourceAgent: true,
        state: true,
        priorityTier: true,
        exposureCents: true,
        exposureBasis: true,
        firstSeenAt: true,
        reopenedCount: true,
        blockedReason: true,
        businessDueAt: true,
        slaDueAt: true,
        loadId: true,
        financialsId: true,
        evidenceId: true,
      },
    });
    if (!row) return null;
    const links = await inboxSourceLinksForRows(tx, orgId, [row]);
    return { row, sourceKinds: links.get(row.id)?.map((link) => link.kind) ?? [] };
  });
  if (!resolved) return null;
  const { row, sourceKinds } = resolved;
  return {
    itemId: row.id,
    version: row.version,
    sourceFingerprint: row.sourceFingerprint,
    proposalHash: row.proposalHash,
    kind: row.kind,
    sourceAgent: row.sourceAgent,
    state: row.state,
    priorityTier: row.priorityTier,
    exposureCents: row.exposureCents,
    exposureBasis: row.exposureBasis,
    ageDays: Math.max(0, dayNumberUTC(now) - dayNumberUTC(row.firstSeenAt)),
    reopenedCount: row.reopenedCount,
    blocked: row.blockedReason !== null,
    businessDueInDays: daysUntilDue(row.businessDueAt, now),
    slaDueInDays: daysUntilDue(row.slaDueAt, now),
    signals: structuredSignalsFromProposedArgs(row.proposedArgs),
    sourceKinds,
    candidateActions: intelligenceActionCandidates(row.kind, row.state),
  };
}

export async function judgeInboxContext(
  context: InboxIntelligenceContext,
  timeoutMs = INBOX_INTELLIGENCE_TIMEOUT_MS
): Promise<IntelligenceCallResult> {
  if (!isOpenRouterDocumentConfigured()) return { status: "unconfigured" };
  const modelFacts = modelFactsFor(context);
  try {
    const result = await openRouterStructuredJson({
      system:
        "You are a billing-operations triage analyst. Judge whether this already-created card deserves human attention now. Use only the structured facts supplied. Never invent money, people, documents, dates, or actions. A recommendation must be exactly one candidate action id or null. Money-changing actions always require a human; you only recommend. Write concise plain text with no markdown. 'watch' means no human action is justified yet; use it only for unpriced, non-urgent cards.",
      schemaName: "haulspan_inbox_card_judgment",
      userText: `CARD_FACTS\n${JSON.stringify(modelFacts)}`,
      schema: JUDGMENT_SCHEMA,
      maxTokens: 500,
      timeoutMs: Math.min(Math.max(Math.trunc(timeoutMs), 500), INBOX_INTELLIGENCE_TIMEOUT_MS),
    });
    if (!result.ok) {
      return result.reason === "unconfigured" ? { status: "unconfigured" } : { status: "failed" };
    }
    const judgment = validateInboxJudgment(result.data, context);
    return judgment ? { status: "completed", judgment } : { status: "failed" };
  } catch (error) {
    captureError(error instanceof Error ? error : new Error("Inbox intelligence call threw"), {
      scope: "inbox.intelligence.judge",
    });
    return { status: "failed" };
  }
}

/** CAS-persist display-only intelligence. The update loses cleanly if a sweep
 * changed the card while the model was running. */
export async function persistInboxJudgment(
  orgId: string,
  context: InboxIntelligenceContext,
  judgment: ValidatedInboxJudgment,
  now: Date
): Promise<boolean> {
  return withOrg(orgId, async (tx) => {
    const latest = await tx.inboxItem.findFirst({
      where: {
        orgId,
        id: context.itemId,
        state: { in: [...OPEN_JUDGMENT_STATES] },
        version: context.version,
        sourceFingerprint: context.sourceFingerprint,
        proposalHash: context.proposalHash,
      },
      select: { proposedArgs: true },
    });
    if (!latest) return false;
    const base = recordOf(latest.proposedArgs) ?? {};
    const aiJudgment: InboxIntelligence = {
      ...judgment,
      modelId: INBOX_INTELLIGENCE_MODEL,
      promptVersion: INBOX_INTELLIGENCE_PROMPT_VERSION,
      generatedAt: now.toISOString(),
      forVersion: context.version,
      forFingerprint: context.sourceFingerprint,
      forProposalHash: context.proposalHash,
    };
    const result = await tx.inboxItem.updateMany({
      where: {
        orgId,
        id: context.itemId,
        state: { in: [...OPEN_JUDGMENT_STATES] },
        version: context.version,
        sourceFingerprint: context.sourceFingerprint,
        proposalHash: context.proposalHash,
      },
      data: {
        proposedArgs: { ...base, aiJudgment } as unknown as Prisma.InputJsonValue,
        modelId: INBOX_INTELLIGENCE_MODEL,
        promptVersion: INBOX_INTELLIGENCE_PROMPT_VERSION,
        confidenceBand: judgment.confidence,
      },
    });
    return result.count === 1;
  });
}
