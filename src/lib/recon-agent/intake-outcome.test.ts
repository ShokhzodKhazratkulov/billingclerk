import { describe, expect, it } from "vitest";
import { incompleteReconIntakeMessage } from "./intake-outcome";

describe("incompleteReconIntakeMessage", () => {
  it("keeps provider failure distinguishable from a completed zero-row parse", () => {
    expect(incompleteReconIntakeMessage({
      aiFallbackDeferred: false,
      aiFallbackUnavailable: true,
    })).toContain("did not complete safely");
    expect(incompleteReconIntakeMessage({
      aiFallbackDeferred: false,
      aiFallbackUnavailable: false,
    })).toBeNull();
  });

  it("keeps invocation-budget deferral distinguishable from semantic emptiness", () => {
    expect(incompleteReconIntakeMessage({
      aiFallbackDeferred: true,
      aiFallbackUnavailable: false,
    })).toContain("deferred");
  });
});
