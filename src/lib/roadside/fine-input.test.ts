import { describe, expect, it } from "vitest";
import { fineInputToCents } from "./fine-input";

/**
 * §8.4 pure half — the C-5 table for the form's submit edge. Falsified by
 * replacing normalizeDollarInput with `String(parseFloat(raw))` in
 * fine-input.ts (the "500,00" case reads 500 -> red).
 */
describe("fineInputToCents", () => {
  it.each([
    ["$500.00", { ok: true, cents: 50000 }],
    ["1,200.5", { ok: true, cents: 120050 }],
    [" $12 ", { ok: true, cents: 1200 }],
    ["0", { ok: true, cents: 0 }],
    ["1,000,000", { ok: true, cents: 100_000_000 }],
    ["1.230", { ok: true, cents: 123 }],
    ["500,00", { ok: false, reason: "unreadable" }],
    ["abc", { ok: false, reason: "unreadable" }],
    ["$", { ok: false, reason: "unreadable" }],
    ["12-15-2026", { ok: false, reason: "unreadable" }],
    ["-5", { ok: false, reason: "unreadable" }],
    ["", { ok: false, reason: "empty" }],
    ["   ", { ok: false, reason: "empty" }],
    [null, { ok: false, reason: "empty" }],
    [undefined, { ok: false, reason: "empty" }],
    ["1,200,000", { ok: false, reason: "too-large" }],
    ["1000000.01", { ok: false, reason: "too-large" }],
    ["1000000.001", { ok: false, reason: "too-large" }],
    ["1.005", { ok: false, reason: "unreadable" }],
    ["999999.999", { ok: false, reason: "unreadable" }],
    ["9".repeat(400), { ok: false, reason: "too-large" }],
  ] as const)("%j -> %j", (raw, expected) => {
    expect(fineInputToCents(raw)).toEqual(expected);
  });
});
