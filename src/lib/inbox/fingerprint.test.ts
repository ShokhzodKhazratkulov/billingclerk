import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canonicalizeFingerprintInput,
  computeSourceFingerprint,
  SOURCE_FINGERPRINT_VERSION_PATTERN,
  SourceFingerprintError,
  INBOX_FINGERPRINT_PATTERN as ATTENTION_FINGERPRINT_PATTERN,
} from "./fingerprint";

const BASE_INPUT = {
  amountCents: 450_000,
  loadEligible: true,
  evidenceId: "ev_1",
  recipient: "ap@broker.example",
};

function fpFor(input: unknown, version = "v1"): string {
  return computeSourceFingerprint(version, input);
}

describe("computeSourceFingerprint — wire format (plan §6.1 'vN:' + SHA-256 digest)", () => {
  it("is the version tag, a colon, and 64 lowercase hex characters", () => {
    expect(fpFor(BASE_INPUT)).toMatch(/^v1:[0-9a-f]{64}$/);
  });

  it("matches the schemas.ts wire pattern exactly (ATTENTION_FINGERPRINT_PATTERN)", () => {
    expect(ATTENTION_FINGERPRINT_PATTERN.test(fpFor(BASE_INPUT))).toBe(true);
    expect(ATTENTION_FINGERPRINT_PATTERN.test(fpFor(BASE_INPUT, "v12"))).toBe(true);
  });

  it("is deterministic across calls with the same input", () => {
    expect(fpFor(BASE_INPUT)).toBe(fpFor(BASE_INPUT));
  });

  it("rejects a malformed version before touching the input", () => {
    expect(() => fpFor(BASE_INPUT, "1")).toThrow(SourceFingerprintError);
    expect(() => fpFor(BASE_INPUT, "V1")).toThrow(SourceFingerprintError);
    expect(() => fpFor(BASE_INPUT, "v1.0")).toThrow(SourceFingerprintError);
    expect(() => fpFor(BASE_INPUT, "")).toThrow(SourceFingerprintError);
    expect(() => fpFor(BASE_INPUT, "v")).toThrow(SourceFingerprintError);
  });

  it("accepts multi-digit and v0 versions (matches the wire pattern's v\\d+, not a stricter rule)", () => {
    expect(() => fpFor(BASE_INPUT, "v0")).not.toThrow();
    expect(() => fpFor(BASE_INPUT, "v12")).not.toThrow();
    expect(SOURCE_FINGERPRINT_VERSION_PATTERN.test("v0")).toBe(true);
    expect(SOURCE_FINGERPRINT_VERSION_PATTERN.test("v12")).toBe(true);
    expect(SOURCE_FINGERPRINT_VERSION_PATTERN.test("v1a")).toBe(false);
  });
});

describe("computeSourceFingerprint — STABLE (key order must not change the digest)", () => {
  it("ignores object key order at the top level", () => {
    const a = fpFor({ a: 1, b: 2, c: 3 });
    const b = fpFor({ c: 3, a: 1, b: 2 });
    expect(a).toBe(b);
  });

  it("ignores object key order at every nesting level", () => {
    const a = fpFor({
      b: 2,
      a: 1,
      nested: { z: "z", y: { second: 2, first: 1 } },
    });
    const b = fpFor({
      nested: { y: { first: 1, second: 2 }, z: "z" },
      a: 1,
      b: 2,
    });
    expect(a).toBe(b);
  });

  it("produces identical canonical text for reordered keys (canonicalizeFingerprintInput)", () => {
    const x = canonicalizeFingerprintInput({ b: 1, a: [3, 1, 2], c: { z: null, y: "s" } });
    expect(x).toBe('{"a":[3,1,2],"b":1,"c":{"y":"s","z":null}}');
  });
});

describe("computeSourceFingerprint — UNSTABLE (a real change must change the digest)", () => {
  it("changes when a scalar value changes", () => {
    const baseline = fpFor(BASE_INPUT);
    expect(fpFor({ ...BASE_INPUT, amountCents: 450_001 })).not.toBe(baseline);
    expect(fpFor({ ...BASE_INPUT, loadEligible: false })).not.toBe(baseline);
    expect(fpFor({ ...BASE_INPUT, recipient: "ap2@broker.example" })).not.toBe(baseline);
  });

  it("changes when a key is added or removed", () => {
    const baseline = fpFor({ a: 1 });
    expect(fpFor({ a: 1, b: 2 })).not.toBe(baseline);
    expect(fpFor({})).not.toBe(baseline);
  });

  it("distinguishes a null-valued key from an absent key", () => {
    expect(fpFor({ a: 1, b: null })).not.toBe(fpFor({ a: 1 }));
  });

  it("distinguishes value TYPE — 1 is not \"1\", false is not \"false\", null is not \"null\"", () => {
    expect(fpFor({ v: 1 })).not.toBe(fpFor({ v: "1" }));
    expect(fpFor({ v: false })).not.toBe(fpFor({ v: "false" }));
    expect(fpFor({ v: null })).not.toBe(fpFor({ v: "null" }));
  });

  it("preserves array order", () => {
    expect(fpFor({ ids: ["a", "b"] })).not.toBe(fpFor({ ids: ["b", "a"] }));
  });

  it("cannot be collided by shifting characters across a field boundary", () => {
    expect(fpFor({ a: "x", b: "yz" })).not.toBe(fpFor({ a: "xy", b: "z" }));
  });
});

describe("computeSourceFingerprint — nested structures are canonicalized recursively", () => {
  it("rejects an unsupported value nested arbitrarily deep inside arrays and objects", () => {
    expect(() =>
      fpFor({ a: [{ b: { c: [1, 2, { d: undefined }] } }] })
    ).toThrow(SourceFingerprintError);
  });

  it("names the exact path to a deeply nested offending value (no wrapper offset)", () => {
    try {
      fpFor({ outer: [{ inner: Number.NaN }] });
      throw new Error("expected a throw");
    } catch (error) {
      expect(error).toBeInstanceOf(SourceFingerprintError);
      // Not "$[1].outer[0].inner" — computeSourceFingerprint no longer wraps
      // the caller's input in a synthetic [version, input] array, so the
      // reported path matches canonicalizeFingerprintInput exactly (B4).
      expect((error as SourceFingerprintError).path).toBe("$.outer[0].inner");
    }
  });

  it("changes the digest for a deeply nested value change", () => {
    const a = fpFor({ outer: { inner: { list: [1, 2, { flag: true }] } } });
    const b = fpFor({ outer: { inner: { list: [1, 2, { flag: false }] } } });
    expect(a).not.toBe(b);
  });
});

describe("computeSourceFingerprint — version prefix changes the digest for identical input", () => {
  it("produces a different fingerprint string for v1 vs v2 over the same input", () => {
    const v1 = fpFor(BASE_INPUT, "v1");
    const v2 = fpFor(BASE_INPUT, "v2");
    expect(v1).not.toBe(v2);
  });

  it("changes the hex digest portion too, not only the visible vN: prefix", () => {
    const v1Digest = fpFor(BASE_INPUT, "v1").split(":")[1];
    const v2Digest = fpFor(BASE_INPUT, "v2").split(":")[1];
    expect(v1Digest).not.toBe(v2Digest);
  });

  it("pins the exact digest for a known (version, input) pair (regression guard for the B4 wrapper-removal format change)", () => {
    // Locks the wrapper-free wire format in place: SHA-256 hex of
    // canonicalize(version) + NUL + canonicalize(input) -- i.e.
    // '"v1"' + NUL + '{"a":1}'. Hard-coded (not recomputed with the same
    // formula the implementation uses) so a future accidental format change
    // fails this test instead of silently re-deriving a new "correct" value.
    // If this ever changes again it must be a deliberate, reviewed
    // digest-format change (a breaking migration once Phase 2 persists
    // fingerprints), not an accidental one.
    expect(computeSourceFingerprint("v1", { a: 1 })).toBe(
      "v1:f917a3fb5ee3db5acd82e972f48ae1ad78300a74d1352da731647617819278c2"
    );

    // Independently reproduced via node:crypto to document HOW the pinned
    // value above was derived, guarding against a copy/paste transcription
    // error in the literal above.
    const canonical = '"v1"' + String.fromCharCode(0) + '{"a":1}';
    const expectedDigest = createHash("sha256").update(canonical, "utf8").digest("hex");
    expect(computeSourceFingerprint("v1", { a: 1 })).toBe(`v1:${expectedDigest}`);
  });
});

describe("computeSourceFingerprint vs canonicalizeFingerprintInput — the two entry points must agree (B4)", () => {
  it("report the identical path for the same rejection inside the input", () => {
    let canonicalPath: string | undefined;
    try {
      canonicalizeFingerprintInput({ outer: [{ inner: Number.NaN }] });
    } catch (error) {
      canonicalPath = (error as SourceFingerprintError).path;
    }

    let computePath: string | undefined;
    try {
      computeSourceFingerprint("v1", { outer: [{ inner: Number.NaN }] });
    } catch (error) {
      computePath = (error as SourceFingerprintError).path;
    }

    expect(canonicalPath).toBe("$.outer[0].inner");
    expect(computePath).toBe(canonicalPath);
  });

  it("give the caller the identical MAX_CANONICAL_DEPTH budget", () => {
    // Builds an object nested `depth` levels deep, e.g. depth=2 => { n: { n: "leaf" } }.
    function nestedObject(depth: number): unknown {
      let value: unknown = "leaf";
      for (let i = 0; i < depth; i += 1) value = { n: value };
      return value;
    }

    // Finds the deepest nesting that does NOT throw for a given entry point.
    function maxNonThrowingDepth(canonicalize: (value: unknown) => void): number {
      for (let depth = 0; depth <= 200; depth += 1) {
        try {
          canonicalize(nestedObject(depth));
        } catch {
          return depth - 1;
        }
      }
      throw new Error("did not find a throwing depth within 200 levels");
    }

    const canonicalMax = maxNonThrowingDepth((value) => canonicalizeFingerprintInput(value));
    const computeMax = maxNonThrowingDepth((value) => computeSourceFingerprint("v1", value));

    // Before the B4 fix, computeSourceFingerprint's synthetic [version, input]
    // wrapper consumed one extra depth level, so computeMax === canonicalMax - 1.
    expect(computeMax).toBe(canonicalMax);
  });
});

describe("canonicalizeFingerprintInput / computeSourceFingerprint — REJECTION, not dropping", () => {
  it("throws on undefined", () => {
    expect(() => canonicalizeFingerprintInput(undefined)).toThrow(SourceFingerprintError);
    expect(() => canonicalizeFingerprintInput({ a: undefined })).toThrow(SourceFingerprintError);
    expect(() => canonicalizeFingerprintInput([undefined])).toThrow(SourceFingerprintError);
  });

  it("throws on a function", () => {
    expect(() => canonicalizeFingerprintInput({ a: () => 1 })).toThrow(SourceFingerprintError);
  });

  it("throws on a symbol", () => {
    expect(() => canonicalizeFingerprintInput({ a: Symbol("x") })).toThrow(SourceFingerprintError);
  });

  it("throws on NaN", () => {
    expect(() => canonicalizeFingerprintInput({ a: Number.NaN })).toThrow(SourceFingerprintError);
  });

  it("throws on Infinity and -Infinity", () => {
    expect(() => canonicalizeFingerprintInput({ a: Number.POSITIVE_INFINITY })).toThrow(
      SourceFingerprintError
    );
    expect(() => canonicalizeFingerprintInput({ a: Number.NEGATIVE_INFINITY })).toThrow(
      SourceFingerprintError
    );
  });

  it("throws on -0 (deliberately stricter than propose-key.ts's -0 === 0 rule)", () => {
    expect(() => canonicalizeFingerprintInput({ a: -0 })).toThrow(SourceFingerprintError);
    expect(() => canonicalizeFingerprintInput(-0)).toThrow(SourceFingerprintError);
  });

  it("accepts ordinary 0 (only the negative-zero form is rejected)", () => {
    expect(() => canonicalizeFingerprintInput({ a: 0 })).not.toThrow();
    expect(canonicalizeFingerprintInput({ a: 0 })).toBe('{"a":0}');
  });

  it("throws on other non-JSON types: bigint, Date, Map, Set", () => {
    expect(() => canonicalizeFingerprintInput({ a: BigInt(1) })).toThrow(SourceFingerprintError);
    expect(() => canonicalizeFingerprintInput({ a: new Date(0) })).toThrow(SourceFingerprintError);
    expect(() => canonicalizeFingerprintInput({ a: new Map() })).toThrow(SourceFingerprintError);
    expect(() => canonicalizeFingerprintInput({ a: new Set() })).toThrow(SourceFingerprintError);
  });

  it("throws on a class instance (not a plain object)", () => {
    class Money {
      cents = 100;
    }
    expect(() => canonicalizeFingerprintInput({ a: new Money() })).toThrow(SourceFingerprintError);
  });

  it("accepts a null-prototype object", () => {
    const bare = Object.create(null) as Record<string, unknown>;
    bare.b = 2;
    bare.a = 1;
    expect(canonicalizeFingerprintInput(bare)).toBe('{"a":1,"b":2}');
  });

  it("fails structurally on a cycle instead of overflowing the stack", () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(() => canonicalizeFingerprintInput(cyclic)).toThrow(SourceFingerprintError);
  });

  it("computeSourceFingerprint propagates rejection rather than hashing a partially-dropped input", () => {
    expect(() => fpFor({ amountCents: 100, note: undefined })).toThrow(SourceFingerprintError);
  });

  it("every rejection names the offending path", () => {
    try {
      canonicalizeFingerprintInput({ amountCents: 100, note: undefined });
      throw new Error("expected a throw");
    } catch (error) {
      expect(error).toBeInstanceOf(SourceFingerprintError);
      expect((error as SourceFingerprintError).path).toBe("$.note");
      expect((error as SourceFingerprintError).message).toContain("undefined");
    }
  });

  it("throws on a sparse-array hole instead of silently skipping it (B3)", () => {
    expect(() => canonicalizeFingerprintInput([1, , 3])).toThrow(SourceFingerprintError);
  });

  it("throws on new Array(n) — every slot is a hole (B3)", () => {
    expect(() => canonicalizeFingerprintInput(new Array(3))).toThrow(SourceFingerprintError);
  });

  it("names the hole's index in the path (B3)", () => {
    try {
      canonicalizeFingerprintInput([1, , 3]);
      throw new Error("expected a throw");
    } catch (error) {
      expect(error).toBeInstanceOf(SourceFingerprintError);
      expect((error as SourceFingerprintError).path).toBe("$[1]");
    }
  });

  it("computeSourceFingerprint also rejects a sparse-array hole (B3)", () => {
    expect(() => fpFor([1, , 3])).toThrow(SourceFingerprintError);
  });

  it("throws on a symbol-keyed own property instead of silently dropping it", () => {
    // PROVEN before the fix: canonicalizeFingerprintInput({ a: 1, [Symbol("secret")]: 999 })
    // equaled the digest of { a: 1 } — a real field, invisible to the digest.
    const withSecret: Record<string | symbol, unknown> = { a: 1 };
    withSecret[Symbol("secret")] = 999;
    expect(() => canonicalizeFingerprintInput(withSecret)).toThrow(SourceFingerprintError);
  });

  it("a symbol-keyed property changes the outcome from a same-shaped plain object (no longer collides)", () => {
    const plain = { a: 1 };
    const withSecret: Record<string | symbol, unknown> = { a: 1 };
    withSecret[Symbol("secret")] = 999;
    expect(canonicalizeFingerprintInput(plain)).toBe('{"a":1}');
    expect(() => canonicalizeFingerprintInput(withSecret)).toThrow(SourceFingerprintError);
  });

  it("throws on a non-enumerable own property instead of silently dropping it", () => {
    const withHidden: Record<string, unknown> = { a: 1 };
    Object.defineProperty(withHidden, "hidden", { value: 999, enumerable: false });
    expect(() => canonicalizeFingerprintInput(withHidden)).toThrow(SourceFingerprintError);
  });

  it("computeSourceFingerprint also rejects a symbol-keyed own property", () => {
    const withSecret: Record<string | symbol, unknown> = { amountCents: 100 };
    withSecret[Symbol("secret")] = 999;
    expect(() => fpFor(withSecret)).toThrow(SourceFingerprintError);
  });
});

describe("canonicalizeFingerprintInput — top-level scalars", () => {
  it("canonicalizes a bare string, number, boolean, and null", () => {
    expect(canonicalizeFingerprintInput("x")).toBe('"x"');
    expect(canonicalizeFingerprintInput(42)).toBe("42");
    expect(canonicalizeFingerprintInput(true)).toBe("true");
    expect(canonicalizeFingerprintInput(false)).toBe("false");
    expect(canonicalizeFingerprintInput(null)).toBe("null");
  });

  it("escapes strings exactly as JSON does", () => {
    expect(canonicalizeFingerprintInput('a"b\\c\nd')).toBe('"a\\"b\\\\c\\nd"');
  });

  it("sorts object keys by UTF-16 code unit, not by locale", () => {
    expect(canonicalizeFingerprintInput({ a: 1, B: 2, Z: 3, b: 4 })).toBe('{"B":2,"Z":3,"a":1,"b":4}');
  });
});
