import "server-only";

import { describe, it, expect } from "vitest";
import { graphThreadId, parseGraphThreadId } from "./thread-id";

/**
 * The thread id is the ONLY identifier LangGraph hands the checkpointer, and the
 * saver derives its tenant tripwire and its graph-version refusal from parsing
 * it. Everything here is about the two ways an identity string fails: two
 * different threads sharing one id (a separator inside a segment, an empty
 * segment), and one thread id parsing into the wrong org.
 */
describe("graph thread ids", () => {
  it("builds the documented scheme", () => {
    expect(
      graphThreadId({
        graphVersion: "1.0.0",
        orgId: "org_default",
        graphName: "proof",
        scopeKey: "item:abc123",
      })
    ).toBe("v1.0.0|org:org_default|g:proof|k:item:abc123");
  });

  it("round-trips every segment, including a scopeKey containing colons", () => {
    const parts = {
      graphVersion: "2.1.0-rc.4",
      orgId: "cme0q7x1a0000",
      graphName: "inbox-intake",
      scopeKey: "tick:2026-08-18T00:00:00.000Z:recon",
    };
    expect(parseGraphThreadId(graphThreadId(parts))).toEqual(parts);
  });

  it("refuses a separator inside any segment (two threads must never share an id)", () => {
    const base = {
      graphVersion: "1.0.0",
      orgId: "org1",
      graphName: "proof",
      scopeKey: "item:1",
    };
    for (const field of ["graphVersion", "orgId", "graphName", "scopeKey"] as const) {
      expect(() => graphThreadId({ ...base, [field]: "a|b" })).toThrow(/must not contain/);
    }
  });

  it("refuses an empty segment", () => {
    const base = {
      graphVersion: "1.0.0",
      orgId: "org1",
      graphName: "proof",
      scopeKey: "item:1",
    };
    for (const field of ["graphVersion", "orgId", "graphName", "scopeKey"] as const) {
      expect(() => graphThreadId({ ...base, [field]: "" })).toThrow(/non-empty/);
    }
  });

  it("refuses an orgId outside withOrg's own charset", () => {
    // `withOrg` (src/lib/with-org.ts) throws on anything outside [A-Za-z0-9_-];
    // an id it would reject must not be mintable into a thread id either.
    expect(() =>
      graphThreadId({
        graphVersion: "1.0.0",
        orgId: "org one",
        graphName: "proof",
        scopeKey: "k",
      })
    ).toThrow(/not a legal identifier/);
  });

  it("REJECTS the inert R3 placeholder shape rather than best-effort parsing it", () => {
    // src/lib/inbox/pipeline-alarms.ts:150 writes `v1:<orgId>:item:<id>` today.
    // Accepting both schemes would make the org tripwire depend on guessing
    // which one a string is in; a tripwire that guesses is not a tripwire.
    expect(() => parseGraphThreadId("v1:org_default:item:abc")).toThrow(
      /expected 4 "\|"-separated segments/
    );
  });

  it("rejects malformed ids loudly (never a null return)", () => {
    for (const bad of [
      "",
      "v1.0.0|org:o|g:proof",
      "v1.0.0|org:o|g:proof|k:x|extra",
      "1.0.0|org:o|g:proof|k:x",
      "v1.0.0|o|g:proof|k:x",
      "v1.0.0|org:o|proof|k:x",
      "v1.0.0|org:o|g:proof|x",
      "v1.0.0|org:|g:proof|k:x",
    ]) {
      expect(() => parseGraphThreadId(bad), `expected a throw for ${JSON.stringify(bad)}`).toThrow();
    }
  });

  it("partitions by graph version — the same scope key under v2 is a DIFFERENT thread", () => {
    const v1 = graphThreadId({
      graphVersion: "1.0.0",
      orgId: "org1",
      graphName: "proof",
      scopeKey: "item:1",
    });
    const v2 = graphThreadId({
      graphVersion: "2.0.0",
      orgId: "org1",
      graphName: "proof",
      scopeKey: "item:1",
    });
    expect(v1).not.toBe(v2);
  });

  it("partitions by org — the same scope key under another org is a DIFFERENT thread", () => {
    const a = graphThreadId({
      graphVersion: "1.0.0",
      orgId: "orgA",
      graphName: "proof",
      scopeKey: "item:1",
    });
    const b = graphThreadId({
      graphVersion: "1.0.0",
      orgId: "orgB",
      graphName: "proof",
      scopeKey: "item:1",
    });
    expect(a).not.toBe(b);
    expect(parseGraphThreadId(a).orgId).toBe("orgA");
  });
});
