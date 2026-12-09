import "server-only";

import {
  Annotation,
  END,
  START,
  StateGraph,
  type LangGraphRunnableConfig,
} from "@langchain/langgraph";
import {
  deriveInboxIntelligenceContext,
  judgeInboxContext,
  persistInboxJudgment,
} from "@/lib/inbox/intelligence";
import type {
  InboxIntelligenceContext,
  ValidatedInboxJudgment,
} from "@/lib/inbox/intelligence-policy";
import { PrismaCheckpointSaver } from "../checkpoint/prisma-saver";
import { invokeGraphDurably } from "../invoke";
import { ENRICH_GRAPH, enrichThreadId } from "./graph-ids";

/**
 * `enrich@v1` — bounded, propose-only judgment over one existing card.
 *
 *     START → derive_context → judge → persist → END
 *
 * State contains only whitelisted structured facts and sanitized output. No
 * email, OCR, document body, reason prose, or action args enter a checkpoint.
 * The graph never changes rank, state, exposure, authorization, or execution;
 * `persist` CASes the advisory output to the exact card facts `derive` read.
 */
const EnrichState = Annotation.Root({
  startedAt: Annotation<string | null>({
    reducer: (_left: string | null, right: string | null) => right,
    default: () => null,
  }),
  context: Annotation<InboxIntelligenceContext | null>({
    reducer: (_left: InboxIntelligenceContext | null, right: InboxIntelligenceContext | null) =>
      right,
    default: () => null,
  }),
  judgment: Annotation<ValidatedInboxJudgment | null>({
    reducer: (
      _left: ValidatedInboxJudgment | null,
      right: ValidatedInboxJudgment | null
    ) => right,
    default: () => null,
  }),
  persisted: Annotation<boolean>({
    reducer: (_left: boolean, right: boolean) => right,
    default: () => false,
  }),
  status: Annotation<string>({
    reducer: (_left: string, right: string) => right,
    default: () => "pending",
  }),
});

function requireString(config: LangGraphRunnableConfig, key: string): string {
  const value: unknown = config.configurable?.[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`enrich-graph: config.configurable.${key} is required`);
  }
  return value;
}
const builder = new StateGraph(EnrichState)
  .addNode("derive_context", async (_state, config: LangGraphRunnableConfig) => {
    const context = await deriveInboxIntelligenceContext(
      requireString(config, "orgId"),
      requireString(config, "itemId"),
      new Date(requireString(config, "graphNow"))
    );
    return {
      context,
      judgment: null,
      persisted: false,
      status: context === null ? "item_missing_or_settled" : "derived",
    };
  })
  .addNode("judge", async (state, config: LangGraphRunnableConfig) => {
    if (state.context === null) return { judgment: null, status: state.status };
    const timeout: unknown = config.configurable?.timeoutMs;
    const result = await judgeInboxContext(
      state.context,
      typeof timeout === "number" ? timeout : undefined
    );
    if (result.status !== "completed") {
      return { judgment: null, status: result.status };
    }
    return { judgment: result.judgment, status: "judged" };
  })
  .addNode("persist", async (state, config: LangGraphRunnableConfig) => {
    if (state.context === null || state.judgment === null) {
      return { persisted: false, status: state.status };
    }
    const persisted = await persistInboxJudgment(
      requireString(config, "orgId"),
      state.context,
      state.judgment,
      new Date(requireString(config, "graphNow"))
    );
    return { persisted, status: persisted ? "persisted" : "stale" };
  })
  .addEdge(START, "derive_context")
  .addEdge("derive_context", "judge")
  .addEdge("judge", "persist")
  .addEdge("persist", END);

export interface RunInboxEnrichGraphInput {
  readonly orgId: string;
  readonly itemId: string;
  readonly now: Date;
  readonly timeoutMs?: number;
}

export interface InboxEnrichGraphOutcome {
  readonly threadId: string;
  readonly status: string;
  readonly persisted: boolean;
}

export async function runInboxEnrichGraph(
  input: RunInboxEnrichGraphInput
): Promise<InboxEnrichGraphOutcome> {
  const saver = new PrismaCheckpointSaver(ENRICH_GRAPH);
  const graph = builder.compile({ checkpointer: saver });
  const threadId = enrichThreadId(input.orgId, input.itemId);
  const config = {
    configurable: {
      orgId: input.orgId,
      itemId: input.itemId,
      thread_id: threadId,
      graphNow: input.now.toISOString(),
      timeoutMs: input.timeoutMs,
    },
  };
  const snapshot = await graph.getState(config);
  const state = await invokeGraphDurably(
    graph,
    snapshot.next.length > 0
      ? null
      : {
          startedAt: input.now.toISOString(),
          context: null,
          judgment: null,
          persisted: false,
          status: "pending",
        },
    config
  );
  return { threadId, status: state.status, persisted: state.persisted === true };
}
