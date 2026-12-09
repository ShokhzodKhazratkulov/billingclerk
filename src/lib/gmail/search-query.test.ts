import { describe, expect, it } from "vitest";
import { buildGmailSearchQuery } from "@/lib/gmail/search-query";

describe("buildGmailSearchQuery", () => {
  it("keeps Gmail operators available for a normal keyword search", () => {
    expect(
      buildGmailSearchQuery({
        query: "  from:broker@example.com   has:attachment  ",
      })
    ).toBe("from:broker@example.com has:attachment");
  });

  it("quotes an exact phrase and escapes embedded quotes and backslashes", () => {
    expect(
      buildGmailSearchQuery({
        query: '  rate "confirmation" \\ final  ',
        exactMatch: true,
      })
    ).toBe('"rate \\"confirmation\\" \\\\ final"');
  });

  it("uses UTC epoch boundaries and makes the selected end day inclusive", () => {
    const from = Math.floor(Date.UTC(2026, 6, 1) / 1_000);
    const dayAfterTo = Math.floor(Date.UTC(2026, 6, 20) / 1_000);

    expect(
      buildGmailSearchQuery({
        query: "invoice",
        from: "2026-07-01",
        to: "2026-07-19",
      })
    ).toBe(`invoice after:${from} before:${dayAfterTo}`);
  });

  it("supports either date boundary without requiring search text", () => {
    const from = Math.floor(Date.UTC(2026, 0, 1) / 1_000);
    const dayAfterTo = Math.floor(Date.UTC(2026, 0, 11) / 1_000);

    expect(buildGmailSearchQuery({ from: "2026-01-01" })).toBe(
      `after:${from}`
    );
    expect(buildGmailSearchQuery({ to: "2026-01-10" })).toBe(
      `before:${dayAfterTo}`
    );
  });

  it("ignores malformed or normalized-overflow date days", () => {
    expect(
      buildGmailSearchQuery({
        query: "claims",
        from: "2026-02-30",
        to: "not-a-day",
      })
    ).toBe("claims");
  });

  it("returns an empty query when no usable criteria exist", () => {
    expect(buildGmailSearchQuery({ query: " \n\t " })).toBe("");
  });
});
