import { describe, expect, it } from "vitest";
import { sanitizeModelText } from "./llm-adjudicate-policy";

describe("sanitizeModelText — injection hardening", () => {
  it("strips line breaks, markdown structure, control characters, and caps length", () => {
    const dirty = "Line one\nLINE TWO\t**bold** # heading `code` <b>tag</b> | pipe";
    const clean = sanitizeModelText(dirty, 300);
    expect(clean).not.toMatch(/[\n\t*#`<>|]/);
    expect(clean).toContain("Line one LINE TWO");
    expect(sanitizeModelText("x".repeat(400), 300)).toHaveLength(300);
    expect(sanitizeModelText(null, 300)).toBe("");
    expect(sanitizeModelText(42, 300)).toBe("");
  });

  it("removes Unicode bidi override and isolate characters", () => {
    const clean = sanitizeModelText("Pay load ‮538157513‬ then ⁧00⁩ now", 300);
    expect(clean).toBe("Pay load 538157513 then 00 now");
    for (const character of clean) {
      const code = character.codePointAt(0) ?? 0;
      expect(code >= 0x202a && code <= 0x202e).toBe(false);
      expect(code >= 0x2066 && code <= 0x2069).toBe(false);
    }
  });

  it("removes invisible format characters and rejects invisible-only reasoning", () => {
    expect(sanitizeModelText("load​15⁠75﻿1635", 300)).toBe("load15751635");
    expect(sanitizeModelText("​​﻿⁠⁩", 300)).toBe("");
  });
});
