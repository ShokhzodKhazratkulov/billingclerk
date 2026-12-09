import "server-only";

/**
 * THE DURABILITY PIN — every graph invocation in this repo goes through here.
 *
 * MEASURED, not assumed. LangGraph resolves durability as
 * `config.durability ?? checkpointDuringDurability ?? configurable.__pregel_durability ?? "async"`
 * (`node_modules/@langchain/langgraph/dist/pregel/index.js:891`), so the DEFAULT
 * is `"async"`. And the loop awaits its outstanding checkpointer writes at a
 * superstep boundary only under `"sync"`:
 *
 *     if (this.durability === "sync") await this._awaitCheckpointerPromises();
 *     — dist/pregel/loop.js:475
 *
 * Under the default, therefore, a superstep can COMPLETE and the loop can move
 * on while the checkpoint write for it is still in flight. `invoke` does await
 * the outstanding promises in its `finally` before returning, so a run that
 * returns normally has flushed — but a process that dies MID-RUN (a pod recycle,
 * an OOM, a Vercel function timeout) takes the unflushed supersteps with it. The
 * observable damage is precisely the thing R9's I-0 proof exists to rule out:
 * an owner's suspended deliberation — the `interrupt()` they were asked to
 * answer — silently missing on restart, with the graph starting over from an
 * earlier step and re-running everything before it.
 *
 * The cost of `"sync"` is one awaited write per superstep. The cost of `"async"`
 * is a lost decision that nobody can tell was lost. This repo pays the former.
 *
 * ⚠️ R10 OBLIGATION. R9 wires no graph to anything, so nothing calls this yet
 * except the proof suite. Every production invocation R10 adds MUST come through
 * `invokeGraphDurably` (or set `durability: "sync"` explicitly and say why not).
 * This is written into `docs/INBOX_CONTRACT.md` so it is a contract term rather
 * than a habit.
 */

/** The only durability this repo runs graphs under. */
export const GRAPH_DURABILITY = "sync" as const;

/** The shape `invokeGraphDurably` needs from a compiled graph. */
export interface DurablyInvokable<TInput, TOutput, TConfig> {
  invoke(input: TInput, config: TConfig): Promise<TOutput>;
}

/**
 * Invoke a compiled graph with the durability pin applied.
 *
 * A config that already carries a DIFFERENT durability THROWS rather than being
 * silently overridden: a caller who wrote `durability: "async"` believed
 * something, and quietly disagreeing with them hides the disagreement. Passing
 * `durability: "sync"` explicitly is allowed and is a no-op.
 */
export function invokeGraphDurably<TInput, TOutput, TConfig extends Record<string, unknown>>(
  graph: DurablyInvokable<TInput, TOutput, TConfig & { durability: typeof GRAPH_DURABILITY }>,
  input: TInput,
  config: TConfig
): Promise<TOutput> {
  const requested = config.durability;
  if (requested !== undefined && requested !== GRAPH_DURABILITY) {
    throw new Error(
      `invokeGraphDurably: refusing durability ${JSON.stringify(requested)} — graph runs in this ` +
        `repo are pinned to ${JSON.stringify(GRAPH_DURABILITY)} so a process death mid-run cannot ` +
        "drop a superstep the loop already moved past. See src/lib/graph/invoke.ts."
    );
  }
  return graph.invoke(input, { ...config, durability: GRAPH_DURABILITY });
}
