import "server-only";

import { describe, it, expect } from "vitest";
import { GRAPH_DURABILITY, invokeGraphDurably } from "./invoke";

/**
 * The pin itself, asserted on a spy. The DB-backed half — that a real graph run
 * through this helper actually persists — is `proof-graph.db.test.ts`, whose
 * every invocation goes through `invokeGraphDurably`.
 */
describe("invokeGraphDurably", () => {
  function spyGraph() {
    const seen: Record<string, unknown>[] = [];
    return {
      seen,
      graph: {
        invoke: async (_input: unknown, config: Record<string, unknown>) => {
          seen.push(config);
          return "ok";
        },
      },
    };
  }

  it("forces durability: sync onto the config the graph receives", async () => {
    const { graph, seen } = spyGraph();
    await invokeGraphDurably(graph, { any: "input" }, { configurable: { orgId: "org1" } });
    expect(seen).toHaveLength(1);
    expect(seen[0].durability).toBe("sync");
    expect(GRAPH_DURABILITY).toBe("sync");
    // …without disturbing anything else the caller passed.
    expect(seen[0].configurable).toEqual({ orgId: "org1" });
  });

  it("passes the input through untouched and returns the graph's result", async () => {
    const { graph } = spyGraph();
    expect(await invokeGraphDurably(graph, "the-input", {})).toBe("ok");
  });

  it("accepts an explicit sync (a no-op) but THROWS on any other durability", async () => {
    const { graph, seen } = spyGraph();
    await invokeGraphDurably(graph, {}, { durability: "sync" });
    expect(seen[0].durability).toBe("sync");

    for (const bad of ["async", "exit"]) {
      expect(() => invokeGraphDurably(graph, {}, { durability: bad })).toThrow(
        /refusing durability/
      );
    }
    // The refusal happens BEFORE the graph is touched — no half-run.
    expect(seen).toHaveLength(1);
  });
});
