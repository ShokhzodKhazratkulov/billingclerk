import "server-only";

import {
  findInboxIntelligenceTargetIds,
  inboxIntelligenceEnabled,
  INBOX_INTELLIGENCE_MAX_TARGETS,
  INBOX_INTELLIGENCE_TIMEOUT_MS,
} from "./intelligence";
import { registerInboxTickHook } from "./tick-hooks";

export const INBOX_INTELLIGENCE_HOOK_NAME = "inbox-ai-enrichment";
export const INBOX_INTELLIGENCE_HOOK_BUDGET_MS = 15_000;

registerInboxTickHook({
  name: INBOX_INTELLIGENCE_HOOK_NAME,
  run: async ({ orgId, now, remainingMs }) => {
    if (!inboxIntelligenceEnabled()) return;
    const budgetMs = Math.max(
      0,
      Math.min(
        INBOX_INTELLIGENCE_HOOK_BUDGET_MS,
        remainingMs ?? INBOX_INTELLIGENCE_HOOK_BUDGET_MS
      )
    );
    if (budgetMs < 1_000) return;
    const deadline = Date.now() + budgetMs;
    const targets = await findInboxIntelligenceTargetIds(
      orgId,
      INBOX_INTELLIGENCE_MAX_TARGETS
    );
    for (const itemId of targets) {
      const available = deadline - Date.now();
      if (available < 1_000) break;
      // Call-time import keeps LangGraph out of the ordinary tick module graph.
      const { runInboxEnrichGraph } = await import("@/lib/graph/graphs/enrich");
      await runInboxEnrichGraph({
        orgId,
        itemId,
        now,
        timeoutMs: Math.min(INBOX_INTELLIGENCE_TIMEOUT_MS, Math.max(500, available - 500)),
      });
    }
  },
});
