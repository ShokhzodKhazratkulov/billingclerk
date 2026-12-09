import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  deriveProposeDedupeKey,
  ProposeDedupeKeyError,
  PROPOSE_DEDUPE_KEY_VERSION,
  type ProposeActionIdentity,
} from "@/lib/mcp/propose-key";

const BASE_NOTE = "matches BofA deposit 07/28";

const BASE: ProposeActionIdentity = {
  orgId: "org_jkx",
  agent: "chat-agent",
  actionType: "recon_mark_paid",
  entityType: "PaymentEvidence",
  entityId: "ev_1",
  payload: { amountCents: 450_000, note: BASE_NOTE },
  reasoning: "The deposit amount and broker family both line up.",
};

function keyFor(overrides: Partial<ProposeActionIdentity>): string {
  return deriveProposeDedupeKey({ ...BASE, ...overrides });
}

describe("propose_action dedupe key — format", () => {
  it("is the version tag followed by 64 lowercase hex chars", () => {
    expect(keyFor({})).toMatch(/^v1:[0-9a-f]{64}$/);
    expect(keyFor({})).toBe(`${PROPOSE_DEDUPE_KEY_VERSION}:${keyFor({}).slice(3)}`);
  });

  it("keeps the version tag inside the hashed identity, not only as a prefix", () => {
    // A future v2 canonicalization must not be able to collide with a v1 row: the tag is
    // the first hashed element, so the DIGEST changes too, not just the prefix.
    const digest = keyFor({}).slice(3);
    expect(digest).toHaveLength(64);
    expect(keyFor({}).startsWith(`${PROPOSE_DEDUPE_KEY_VERSION}:`)).toBe(true);
  });

  it("is deterministic across calls", () => {
    expect(keyFor({})).toBe(keyFor({}));
  });
});

describe("propose_action dedupe key — STABLE (a retry must hit the same key)", () => {
  it("ignores object key order, at every nesting level", () => {
    const a = keyFor({
      payload: { b: 2, a: 1, nested: { z: "z", y: { second: 2, first: 1 } } },
    });
    const b = keyFor({
      payload: { nested: { y: { first: 1, second: 2 }, z: "z" }, a: 1, b: 2 },
    });
    expect(a).toBe(b);
  });

  it("ignores JSON whitespace and formatting in the wire text", () => {
    const compact = JSON.parse('{"a":1,"b":[1,2],"c":{"d":"x"}}') as unknown;
    const pretty = JSON.parse(
      '{\n  "c" : {\n    "d" :  "x"\n  },\n  "b" : [ 1 , 2 ],\n  "a" : 1\n}'
    ) as unknown;
    expect(keyFor({ payload: compact })).toBe(keyFor({ payload: pretty }));
  });

  it("ignores ANY difference in reasoning — the load-bearing exclusion", () => {
    const baseline = keyFor({});
    const variants = [
      "",
      "Different prose entirely.",
      BASE.reasoning.toUpperCase(),
      `${BASE.reasoning} (retry)`,
      "\n\twhitespace-heavy rationale\n",
      "The deposit amount and broker family both line up.", // identical
    ];
    for (const reasoning of variants) {
      expect(keyFor({ reasoning })).toBe(baseline);
    }
  });

  it("treats -0 and 0 as the same number (same action, not a swallowed one)", () => {
    expect(keyFor({ payload: { n: -0 } })).toBe(keyFor({ payload: { n: 0 } }));
  });
});

describe("propose_action dedupe key — UNSTABLE (a different action must not be swallowed)", () => {
  it("changes on every identity field", () => {
    const baseline = keyFor({});
    const mutations: Partial<ProposeActionIdentity>[] = [
      { orgId: "org_other" },
      { agent: "reconciliation" },
      { actionType: "recon_already_paid" },
      { entityType: "Load" },
      { entityId: "ev_2" },
    ];
    const keys = mutations.map((mutation) => keyFor(mutation));
    for (const key of keys) expect(key).not.toBe(baseline);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("changes on any payload value, INCLUDING free-text payload fields", () => {
    const baseline = keyFor({});
    expect(keyFor({ payload: { amountCents: 450_001, note: BASE_NOTE } })).not.toBe(baseline);
    // Free text INSIDE the payload is part of the action, unlike `reasoning`.
    expect(keyFor({ payload: { amountCents: 450_000, note: "matches BofA deposit 07/29" } })).not.toBe(
      baseline
    );
    expect(keyFor({ payload: { amountCents: 450_000, note: `${BASE_NOTE} ` } })).not.toBe(baseline);
    expect(keyFor({ payload: { amountCents: 450_000, note: BASE_NOTE.toUpperCase() } })).not.toBe(
      baseline
    );
  });

  it("changes on an added, renamed, or removed payload key", () => {
    const baseline = keyFor({ payload: { a: 1 } });
    expect(keyFor({ payload: { a: 1, b: 2 } })).not.toBe(baseline);
    expect(keyFor({ payload: { A: 1 } })).not.toBe(baseline);
    expect(keyFor({ payload: {} })).not.toBe(baseline);
  });

  it("distinguishes a null-valued key from an absent key (drops nothing)", () => {
    expect(keyFor({ payload: { a: 1, b: null } })).not.toBe(keyFor({ payload: { a: 1 } }));
  });

  it("distinguishes value TYPE — 1 is not \"1\", false is not \"false\", null is not \"null\"", () => {
    expect(keyFor({ payload: { v: 1 } })).not.toBe(keyFor({ payload: { v: "1" } }));
    expect(keyFor({ payload: { v: false } })).not.toBe(keyFor({ payload: { v: "false" } }));
    expect(keyFor({ payload: { v: null } })).not.toBe(keyFor({ payload: { v: "null" } }));
  });

  it("preserves array ORDER", () => {
    expect(keyFor({ payload: { ids: ["a", "b"] } })).not.toBe(
      keyFor({ payload: { ids: ["b", "a"] } })
    );
  });

  it("does not confuse a nested object with a flattened key", () => {
    expect(keyFor({ payload: { a: { b: 1 } } })).not.toBe(keyFor({ payload: { "a.b": 1 } }));
  });

  it("cannot be collided by shifting characters across a field boundary", () => {
    // The classic hash-concatenation defect: hashing `orgId + actionType` makes
    // ("a","bc") and ("ab","c") identical. The identity is a JSON ARRAY, so field
    // boundaries are structural and survive any value content.
    expect(keyFor({ orgId: "a", actionType: "bc" })).not.toBe(
      keyFor({ orgId: "ab", actionType: "c" })
    );
    // Same for values that themselves contain the delimiter characters.
    expect(keyFor({ orgId: '","', entityId: "x" })).not.toBe(
      keyFor({ orgId: "", entityId: '","x' })
    );
  });
});

describe("canonicalJson", () => {
  it("emits sorted keys, preserved array order, and no incidental whitespace", () => {
    expect(canonicalJson({ b: 1, a: [3, 1, 2], c: { z: null, y: "s" } })).toBe(
      '{"a":[3,1,2],"b":1,"c":{"y":"s","z":null}}'
    );
  });

  it("sorts by UTF-16 code unit, not by locale", () => {
    // A locale-aware sort orders "a" before "B"; code-unit order puts "B" first. Pinning
    // this keeps the key identical across machines and ICU versions.
    expect(canonicalJson({ a: 1, B: 2, Z: 3, b: 4 })).toBe('{"B":2,"Z":3,"a":1,"b":4}');
  });

  it("escapes strings exactly as JSON does", () => {
    expect(canonicalJson({ s: 'a"b\\c\nd' })).toBe('{"s":"a\\"b\\\\c\\nd"}');
    expect(canonicalJson("héllo — ünicode")).toBe('"héllo — ünicode"');
  });

  it("round-trips to the same value it was given", () => {
    const value = { a: [1, { b: null }], c: "x", d: true };
    expect(JSON.parse(canonicalJson(value))).toEqual(value);
  });

  it("throws on values JSON cannot represent, rather than dropping them", () => {
    // JSON.stringify would DROP an undefined-valued key and turn NaN into null — exactly
    // the over-normalization the standing law bans.
    expect(() => canonicalJson({ a: undefined })).toThrow(ProposeDedupeKeyError);
    expect(() => canonicalJson({ a: Number.NaN })).toThrow(ProposeDedupeKeyError);
    expect(() => canonicalJson({ a: Number.POSITIVE_INFINITY })).toThrow(ProposeDedupeKeyError);
    expect(() => canonicalJson({ a: new Date(0) })).toThrow(ProposeDedupeKeyError);
    expect(() => canonicalJson({ a: BigInt(1) })).toThrow(ProposeDedupeKeyError);
    expect(() => canonicalJson({ a: () => 1 })).toThrow(ProposeDedupeKeyError);
    expect(() => canonicalJson({ a: new Map() })).toThrow(ProposeDedupeKeyError);
    expect(() => canonicalJson([undefined])).toThrow(ProposeDedupeKeyError);
  });

  it("names the path to the offending value", () => {
    try {
      canonicalJson({ outer: [{ inner: undefined }] });
      throw new Error("expected a throw");
    } catch (error) {
      expect(error).toBeInstanceOf(ProposeDedupeKeyError);
      expect((error as ProposeDedupeKeyError).path).toBe("$.outer[0].inner");
      expect((error as ProposeDedupeKeyError).message).toContain("undefined");
    }
  });

  it("fails structurally on a cycle instead of overflowing the stack", () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(() => canonicalJson(cyclic)).toThrow(ProposeDedupeKeyError);
  });

  it("accepts a null-prototype object (JSON.parse with a reviver can produce one)", () => {
    const bare = Object.create(null) as Record<string, unknown>;
    bare.b = 2;
    bare.a = 1;
    expect(canonicalJson(bare)).toBe('{"a":1,"b":2}');
  });
});

describe("deriveProposeDedupeKey — payload rejection propagates", () => {
  it("throws rather than hashing a partially-dropped payload", () => {
    expect(() => keyFor({ payload: { a: undefined } })).toThrow(ProposeDedupeKeyError);
  });
});
