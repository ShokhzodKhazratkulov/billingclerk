import { describe, it, expect } from "vitest";

/**
 * THE AUTONOMY PICKER MAY NOT OFFER WHAT THE SERVER REFUSES.
 *
 * `SELECTABLE_AUTONOMY` (the "use client" settings card) and
 * `SERVER_ACCEPTED_AUTONOMY` (`src/lib/ar-agent/config.ts`, `server-only`) are
 * two separate literals ON PURPOSE — DEFECT_LOG C-8 forbids the client
 * component importing the server module, so they cannot be one constant. Two
 * literals encoding one policy is exactly the C-17 drift shape: a tightening
 * lands on the server, the picker keeps offering the retired tier, and every
 * choice but one 400s on save.
 *
 * Nothing but a test can hold them equal, so this is that test. It is
 * importable in vitest because the config alias shims `server-only` to Next's
 * empty module (see vitest.config.ts), and because the component module's
 * top level only defines constants and a function.
 */
import { SELECTABLE_AUTONOMY } from "./ar-agent-section";
import { SERVER_ACCEPTED_AUTONOMY } from "@/lib/ar-agent/config";

describe("the settings picker and the server's accepted set", () => {
  it("offer exactly the same autonomy tiers, in the same order", () => {
    expect([...SELECTABLE_AUTONOMY]).toEqual([...SERVER_ACCEPTED_AUTONOMY]);
  });

  it("is the signed na-policy-v1 Decision 3 set: draft-only, and only that", () => {
    // Restated literally so a future edit that changes BOTH lists together
    // still has to confront the signed decision rather than sliding past it.
    expect([...SERVER_ACCEPTED_AUTONOMY]).toEqual(["draft-only"]);
  });
});
