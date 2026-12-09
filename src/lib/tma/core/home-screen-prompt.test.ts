import { describe, expect, it } from "vitest";
import {
  parsePromptState,
  shouldOfferHomeScreen,
  type HomeScreenPromptInput,
} from "@/lib/tma/core/home-screen-prompt";

const base: HomeScreenPromptInput = {
  isSupported: true,
  status: "missed",
  stored: null,
  completedFlow: true,
};

describe("parsePromptState", () => {
  it("accepts the three known states", () => {
    expect(parsePromptState("pending")).toBe("pending");
    expect(parsePromptState("dismissed")).toBe("dismissed");
    expect(parsePromptState("added")).toBe("added");
  });

  it("treats absent or corrupt records as no record", () => {
    expect(parsePromptState(null)).toBeNull();
    expect(parsePromptState("")).toBeNull();
    expect(parsePromptState("{}")).toBeNull();
    expect(parsePromptState("DISMISSED")).toBeNull();
  });
});

describe("shouldOfferHomeScreen", () => {
  it("offers after a completed flow on a supported host", () => {
    expect(shouldOfferHomeScreen(base)).toBe(true);
  });

  it("never offers on first launch, before any completed flow", () => {
    expect(shouldOfferHomeScreen({ ...base, completedFlow: false })).toBe(false);
  });

  it("never offers on hosts below 8.0", () => {
    expect(shouldOfferHomeScreen({ ...base, isSupported: false })).toBe(false);
    expect(shouldOfferHomeScreen({ ...base, status: "unsupported" })).toBe(false);
  });

  it("never offers when the icon is already installed", () => {
    expect(shouldOfferHomeScreen({ ...base, status: "added" })).toBe(false);
  });

  it("respects a previous dismissal permanently", () => {
    expect(shouldOfferHomeScreen({ ...base, stored: "dismissed" })).toBe(false);
    expect(shouldOfferHomeScreen({ ...base, stored: "added" })).toBe(false);
  });

  it("re-offers when a previous offer was shown but not acted on", () => {
    expect(shouldOfferHomeScreen({ ...base, stored: "pending" })).toBe(true);
  });

  it("offers when the host is quiet about status", () => {
    // A false negative (never offering) costs more than a false positive
    // (offering to someone who already installed it).
    expect(shouldOfferHomeScreen({ ...base, status: "unknown" })).toBe(true);
  });

  it("ignores a corrupt stored record rather than wedging", () => {
    expect(shouldOfferHomeScreen({ ...base, stored: "garbage" })).toBe(true);
  });
});
