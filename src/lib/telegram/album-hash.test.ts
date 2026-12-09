import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { albumContentHash } from "./album-hash";

/**
 * albumContentHash is the dedup fingerprint for a photographed rate-con sent as an
 * album. It MUST be deterministic AND order-independent: album members arrive as N
 * separate webhook updates whose order the worker can't guarantee, so re-forwarding
 * the same album (same photos, any arrival order) must produce the SAME hash → the
 * same P2002 dedup path a single file takes.
 */
describe("albumContentHash", () => {
  const a = "aaaa";
  const b = "bbbb";
  const c = "cccc";

  it("is ORDER-INDEPENDENT (member arrival order does not change the hash)", () => {
    const h1 = albumContentHash([a, b, c]);
    const h2 = albumContentHash([c, a, b]);
    const h3 = albumContentHash([b, c, a]);
    expect(h1).toBe(h2);
    expect(h2).toBe(h3);
  });

  it("is DETERMINISTIC (same input → same output across calls)", () => {
    expect(albumContentHash([a, b])).toBe(albumContentHash([a, b]));
  });

  it("matches the documented derivation: sha256 of the sorted hashes joined by \\n", () => {
    const expected = createHash("sha256").update([a, b, c].sort().join("\n")).digest("hex");
    expect(albumContentHash([b, a, c])).toBe(expected);
  });

  it("differs when the member SET differs (a different album → a different hash)", () => {
    expect(albumContentHash([a, b])).not.toBe(albumContentHash([a, c]));
    expect(albumContentHash([a, b])).not.toBe(albumContentHash([a, b, c]));
  });

  it("never collides with a single member's own raw byte-hash (album ≠ page)", () => {
    // A single-photo load stores the RAW sha256; an album hashes OF the hashes, so a
    // one-member album can't accidentally equal that member's own byte hash.
    expect(albumContentHash([a])).not.toBe(a);
  });

  it("does not mutate the caller's array (sorts a copy)", () => {
    const input = [c, a, b];
    albumContentHash(input);
    expect(input).toEqual([c, a, b]);
  });
});
