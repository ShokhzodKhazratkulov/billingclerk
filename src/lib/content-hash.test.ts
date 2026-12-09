import { describe, it, expect } from "vitest";
import { sha256Hex } from "./content-hash";

describe("sha256Hex", () => {
  it("is deterministic — same bytes -> same hash (the dedup guarantee)", () => {
    const a = sha256Hex(Buffer.from("rate-con bytes"));
    const b = sha256Hex(Buffer.from("rate-con bytes"));
    expect(a).toBe(b);
  });
  it("differs for different bytes (an edited/different file is not a dup)", () => {
    expect(sha256Hex(Buffer.from("file A"))).not.toBe(sha256Hex(Buffer.from("file B")));
  });
  it("returns a 64-char hex string", () => {
    expect(sha256Hex(Buffer.from("x"))).toMatch(/^[0-9a-f]{64}$/);
  });
});
