import "server-only";

import {
  Annotation,
  Command,
  END,
  START,
  StateGraph,
  interrupt,
  type LangGraphRunnableConfig,
} from "@langchain/langgraph";
import { withOrg } from "@/lib/with-org";
import { isTerminalItemState } from "@/lib/inbox/contract";
import { findInboxAction } from "@/lib/inbox/actions/catalog";
import { PrismaCheckpointSaver } from "../checkpoint/prisma-saver";
import { invokeGraphDurably } from "../invoke";
import { DECIDE_GRAPH, decideThreadId } from "./graph-ids";

/**
 * `decide@v1` — one thread per `InboxItem`, and THE ONLY GRAPH THAT INTERRUPTS.
 *
 *     START → propose ──(nothing to ask)──→ END
 *                └──→ gate [interrupt()] → follow_up → END
 *
 * ============================================================================
 * THE EFFECT-FIRST RESUME LAW — the single most important thing in this file
 * ============================================================================
 *
 * The owner's approval does NOT flow into the money through this graph. The
 * order is, and must remain:
 *
 *     1. the EXECUTOR runs      (`executeInboxAction` — advisory lock, command
 *                                ledger, CAS, precondition re-derive, effect,
 *                                critical audit, ONE commit, then observe)
 *     2. the graph LEARNS       (`resumeDecideThread`, after the executor
 *                                returned, outside every transaction)
 *
 * WHY THAT ORDER IS NOT NEGOTIABLE. R9 MEASURED that a node re-runs FROM ITS TOP
 * when a run resumes past an `interrupt()` (`proof-graph.db.test.ts`). Anything a
 * node does before its interrupt happens AGAIN. A graph that booked money before
 * asking would book it twice, and `docs/INBOX_CONTRACT.md` §0 says why no
 * checkpointer can save it: the checkpointer has no idempotency key, no CAS
 * against domain state, and no honest `Unknown` terminal. `InboxCommand` has all
 * three. So the graph is downstream of the money, permanently.
 *
 * THE COROLLARY, AND IT IS THE R10 GATE: **an item with no thread — or with a
 * thread nobody can resume — is still fully decidable.** The executor never
 * reads a checkpoint, never waits for one, and never fails because one is
 * missing; `executor-local.ts` calls `resumeDecideThread` in a `try/catch` that
 * reports and swallows, AFTER the result the caller gets is already decided.
 * `InboxItem.threadId` names the thread this graph WOULD use; it does not
 * promise that a checkpoint exists behind it, and nothing may start depending on
 * one. Proven by killing a run mid-interrupt and driving the item to a correct,
 * money-verified resolution with the graph absent (`decide-kill.db.test.ts`).
 *
 * ============================================================================
 * WHAT EACH NODE MAY DO
 * ============================================================================
 *
 * `propose` is a PURE DERIVATION of Postgres rows: it reads the item and asks
 * the action catalog what that item's proposed action is. It writes nothing. It
 * is therefore free to re-run any number of times — which it will, because a
 * lost checkpoint costs exactly one re-derivation (I-0).
 *
 * `gate` does NOTHING before its `interrupt()`, deliberately: every statement
 * placed above that line is a statement that runs twice.
 *
 * `follow_up` is v1-minimal by instruction: ONE resolved-sibling re-check. It
 * reads which other non-terminal items describe the same entity and records
 * their ids in the checkpoint. IT SEEDS NO ITEMS. Producers own item creation
 * (`docs/INBOX_CONTRACT.md` §6: the executor is the only writer of `state`, and
 * producers are the only writers of new cards); this node is the seam where a
 * later release calls one, and calling it from here today would give the graph a
 * writing hand it has not earned.
 */

/** What the owner is being asked to approve. Derived, never stored — the item
 *  and the catalog are the source, and both are re-read on every re-entry. */
export interface DecideApprovalRequest {
  readonly itemId: string;
  readonly actionId: string;
  readonly actionVersion: number;
  readonly actionLabel: string;
  readonly mutatesMoney: boolean;
  readonly requiredRoles: readonly string[];
  /** The CAS pair the executor will be handed. Carried so the approval and the
   *  execution describe the same version of the same facts. */
  readonly expectedVersion: number;
  readonly expectedFingerprint: string;
  /** NULL means "no exposure is derivable" — a finding, never 0 (C-5). */
  readonly exposureCents: number | null;
  readonly exposureBasis: string;
  readonly entityType: string;
  readonly entityId: string;
}

/** What the executor hands back once the money has already committed. */
export interface DecideResumeValue {
  /** `InboxCommand.id`, or null for a refusal that never created one. */
  readonly commandId: string | null;
  /** `InboxActionResult.outcome` — succeeded | processing | failed | rejected | unknown. */
  readonly outcome: string;
}

const DecideState = Annotation.Root({
  /** Input channel — `{}` is not a legal start input (see `engine-graph.ts`). */
  startedAt: Annotation<string | null>({
    reducer: (_left: string | null, right: string | null) => right,
    default: () => null,
  }),
  request: Annotation<DecideApprovalRequest | null>({
    reducer: (_left: DecideApprovalRequest | null, right: DecideApprovalRequest | null) => right,
    default: () => null,
  }),
  /** Why no approval was asked for, when none was. */
  noRequestReason: Annotation<string | null>({
    reducer: (_left: string | null, right: string | null) => right,
    default: () => null,
  }),
  outcome: Annotation<DecideResumeValue | null>({
    reducer: (_left: DecideResumeValue | null, right: DecideResumeValue | null) => right,
    default: () => null,
  }),
  /** Non-terminal siblings describing the same entity, as of the follow-up. */
  followUpItemIds: Annotation<string[]>({
    reducer: (_left: string[], right: string[]) => right,
    default: () => [],
  }),
});

function requireString(config: LangGraphRunnableConfig, key: string): string {
  const value: unknown = config.configurable?.[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`decide-graph: config.configurable.${key} is required`);
  }
  return value;
}

const builder = new StateGraph(DecideState)
  .addNode("propose", async (_state, config: LangGraphRunnableConfig) => {
    const orgId = requireString(config, "orgId");
    const itemId = requireString(config, "itemId");
    const item = await withOrg(orgId, (tx) =>
      tx.inboxItem.findFirst({
        where: { orgId, id: itemId },
        select: {
          id: true,
          state: true,
          version: true,
          sourceFingerprint: true,
          proposedActionKey: true,
          exposureCents: true,
          exposureBasis: true,
          entityType: true,
          entityId: true,
        },
      })
    );
    if (!item) return { request: null, noRequestReason: "item_missing" };
    if (isTerminalItemState(item.state)) {
      return { request: null, noRequestReason: "item_terminal" };
    }
    if (!item.proposedActionKey) return { request: null, noRequestReason: "no_proposed_action" };
    const action = findInboxAction(item.proposedActionKey);
    // An item naming an action this build does not have is a finding, not a
    // crash: say which, and ask for nothing.
    if (!action) return { request: null, noRequestReason: "action_unknown" };

    const request: DecideApprovalRequest = {
      itemId: item.id,
      actionId: action.id,
      actionVersion: action.version,
      actionLabel: action.label,
      mutatesMoney: action.mutatesMoney,
      requiredRoles: action.requiredRoles,
      expectedVersion: item.version,
      expectedFingerprint: item.sourceFingerprint,
      exposureCents: item.exposureCents,
      exposureBasis: item.exposureBasis,
      entityType: item.entityType,
      entityId: item.entityId,
    };
    return { request, noRequestReason: null };
  })
  .addNode("gate", (state) => {
    // NOTHING ABOVE THIS LINE. On resume the node re-runs from its top (R9's
    // measured assumption (a)), so any statement here would execute twice.
    const outcome = interrupt<DecideApprovalRequest | null, DecideResumeValue>(state.request);
    return { outcome };
  })
  .addNode("follow_up", async (_state, config: LangGraphRunnableConfig) => {
    const orgId = requireString(config, "orgId");
    const itemId = requireString(config, "itemId");
    const siblings = await withOrg(orgId, async (tx) => {
      const self = await tx.inboxItem.findFirst({
        where: { orgId, id: itemId },
        select: { entityType: true, entityId: true },
      });
      if (!self) return [];
      // `state: { not: "Resolved" }` is safe here and only here because
      // `InboxItem.state` is NOT NULL with a default (`schema.prisma`), so
      // Prisma's `{ not: }` cannot silently drop NULL rows (DEFECT_LOG C-1) —
      // the same predicate, and the same justification, as the two hand-written
      // partial uniques and `pipeline-alarms.ts`.
      return tx.inboxItem.findMany({
        where: {
          orgId,
          entityType: self.entityType,
          entityId: self.entityId,
          // prisma-not-ok: state is non-nullable, confirmed above.
          state: { not: "Resolved" },
          // prisma-not-ok: `id` is the primary key, NOT NULL by definition.
          id: { not: itemId },
        },
        select: { id: true },
        orderBy: { id: "asc" },
        take: 50,
      });
    });
    return { followUpItemIds: siblings.map((s) => s.id) };
  })
  .addEdge(START, "propose")
  .addConditionalEdges("propose", (state) => (state.request === null ? END : "gate"), [END, "gate"])
  .addEdge("gate", "follow_up")
  .addEdge("follow_up", END);

function compileDecideGraph() {
  const saver = new PrismaCheckpointSaver(DECIDE_GRAPH);
  return { saver, graph: builder.compile({ checkpointer: saver }) };
}

function decideConfig(orgId: string, itemId: string) {
  return {
    configurable: {
      // SESSION-DERIVED (contract §12). Every caller of this module runs under an
      // org it resolved itself: the executor's `input.orgId`, which
      // `executeInboxAction` asserts equals `input.actor.orgId` — the org the
      // credential resolved to, never a body field.
      orgId,
      thread_id: decideThreadId(orgId, itemId),
      itemId,
    },
  };
}

export interface StartDecideThreadResult {
  readonly threadId: string;
  /** The approval the owner is being asked for, or null when nothing is asked. */
  readonly request: DecideApprovalRequest | null;
  readonly noRequestReason: string | null;
  /** True when the run is suspended on `interrupt()` awaiting an execution. */
  readonly awaitingDecision: boolean;
}

/**
 * Derive the item's approval request and suspend on it.
 *
 * ⚠️ A SECOND CALL ON AN ALREADY-SUSPENDED THREAD RETURNS THE CHECKPOINTED
 * REQUEST, NOT A FRESH DERIVATION — and an earlier draft of this comment claimed
 * the opposite, which is worth spelling out because the mistake is the natural
 * one. Resuming runs ONLY the pending task: `gate` re-raises its interrupt, and
 * `propose`'s output is restored from the checkpoint rather than recomputed
 * (R9's measured semantics, `proof-graph.db.test.ts` — a node whose result came
 * out of a checkpoint does not re-run). So the `expectedVersion` /
 * `expectedFingerprint` a suspended thread keeps serving are the ones it was
 * suspended WITH, and they go stale the moment a producer re-derives the item.
 *
 * THAT IS SAFE ONLY BECAUSE OF TWO OTHER FACTS, and a caller must know both:
 *
 *  - THE CAS IS THE AUTHORITY, NOT THE REQUEST. A stale pair does not book
 *    anything: `executor-claim.ts` re-checks `(version, sourceFingerprint)` and
 *    the live preconditions inside the effect transaction and REFUSES. The worst
 *    a stale request can do is produce a refusal.
 *  - A REFUSAL COMPLETES THE THREAD. `executor-local.ts` tells the graph about
 *    every outcome, refusals included, so the suspended `gate` resumes, the run
 *    reaches END, and the NEXT call to this function starts a fresh run in which
 *    `propose` does re-derive against live rows. Without that the thread would
 *    serve its stale request forever — the livelock the R10 review caught.
 */
export async function startDecideThread(
  orgId: string,
  itemId: string,
  now: Date
): Promise<StartDecideThreadResult> {
  const { graph } = compileDecideGraph();
  const config = decideConfig(orgId, itemId);
  const snapshot = await graph.getState(config);
  const state = await invokeGraphDurably(
    graph,
    snapshot.next.length > 0 ? null : { startedAt: now.toISOString() },
    config
  );
  const after = await graph.getState(config);
  return {
    threadId: config.configurable.thread_id,
    request: state.request ?? null,
    noRequestReason: state.noRequestReason ?? null,
    awaitingDecision: after.next.includes("gate"),
  };
}

export interface ResumeDecideThreadResult {
  readonly threadId: string;
  /** False when there was nothing to resume — no thread, or no pending gate.
   *  THE NORMAL CASE, not an error: an item with no thread is fully decidable. */
  readonly resumed: boolean;
  readonly reason?: string;
  readonly followUpItemIds?: readonly string[];
}

/**
 * Tell the thread what the executor already did. Called AFTER the effect and its
 * receipt have committed — never before, never inside a transaction.
 *
 * Returns rather than throws for "nothing to resume", because that is the state
 * of every item nobody opened a graph thread for, which is most of them.
 */
export async function resumeDecideThread(input: {
  orgId: string;
  itemId: string;
  commandId: string | null;
  outcome: string;
}): Promise<ResumeDecideThreadResult> {
  const { graph } = compileDecideGraph();
  const config = decideConfig(input.orgId, input.itemId);
  const snapshot = await graph.getState(config);
  if (!snapshot.next.includes("gate")) {
    return {
      threadId: config.configurable.thread_id,
      resumed: false,
      reason: snapshot.next.length === 0 ? "no_pending_interrupt" : `pending:${snapshot.next.join(",")}`,
    };
  }
  const resumeValue: DecideResumeValue = { commandId: input.commandId, outcome: input.outcome };
  const state = await invokeGraphDurably(graph, new Command({ resume: resumeValue }), config);
  return {
    threadId: config.configurable.thread_id,
    resumed: true,
    followUpItemIds: state.followUpItemIds ?? [],
  };
}
