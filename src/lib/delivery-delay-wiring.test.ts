import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DELIVERED_DELAY_CLEAR } from "./load-status";

describe("delivery clears delay state", () => {
  it("defines the complete clear patch", () => {
    expect(DELIVERED_DELAY_CLEAR).toEqual({ delayReason: null, delayedAt: null });
  });

  it.each([
    "src/app/api/loads/route.ts",
    "src/app/api/tma/deliver/route.ts",
    "src/lib/telegram/intents.ts",
  ])("wires the shared clear patch into %s", (path) => {
    expect(readFileSync(path, "utf8")).toContain("DELIVERED_DELAY_CLEAR");
  });
});
