import { describe, expect, it } from "vitest";

import { paymentTimingDisplay } from "@/lib/pay-velocity";

describe("paymentTimingDisplay", () => {
  it.each([
    [88, "Net 30", "88 days late", "Terms: Net 30", "late"],
    [1, "Immediately", "1 day late", "Terms: Immediately", "late"],
    [0, "10 business days after delivery", "On time", "Terms: 10 business days after delivery", "on-time"],
    [-6, "Net 15", "6 days early", "Terms: Net 15", "early"],
  ] as const)(
    "formats %i relative days without subtracting payment terms again",
    (days, terms, label, termsLabel, tone) => {
      expect(paymentTimingDisplay(days, terms)).toEqual({
        label,
        termsLabel,
        tone,
      });
    }
  );

  it.each([null, "", "Other", "N/A business days after N/A", "unknown"])(
    "does not present placeholder terms as business data (%s)",
    (terms) => {
      expect(paymentTimingDisplay(12, terms).termsLabel).toBe(
        "Terms unavailable"
      );
    }
  );
});
