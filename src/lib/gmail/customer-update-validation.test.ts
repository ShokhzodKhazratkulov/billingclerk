import { describe, expect, it } from "vitest";
import {
  gmailCustomerUpdatePolicySchema,
  gmailCustomerUpdateResolutionSchema,
  normalizeCustomerUpdateAddresses,
} from "@/lib/gmail/customer-update-validation";

const validPolicy = {
  gmailConnectionId: "gmail-connection-1",
  enabled: true,
  toAddresses: ["broker@example.com"],
  ccAddresses: [],
  intervalMinutes: 120,
  inTransitOnly: true,
  suppressWhenDelayed: true,
  includeLatestGps: true,
  attachRateConfirmations: false,
  settingsVersion: 2,
} as const;

describe("Gmail customer-update validation", () => {
  it("accepts the supported schedule and preserves explicit safety settings", () => {
    expect(gmailCustomerUpdatePolicySchema.parse(validPolicy)).toEqual(
      validPolicy
    );

    for (const intervalMinutes of [60, 120, 240, 360]) {
      expect(
        gmailCustomerUpdatePolicySchema.safeParse({
          ...validPolicy,
          intervalMinutes,
        }).success
      ).toBe(true);
    }
  });

  it("rejects unsupported intervals, malformed IDs, and unknown fields", () => {
    expect(
      gmailCustomerUpdatePolicySchema.safeParse({
        ...validPolicy,
        intervalMinutes: 180,
      }).success
    ).toBe(false);
    expect(
      gmailCustomerUpdatePolicySchema.safeParse({
        ...validPolicy,
        gmailConnectionId: "../another-tenant",
      }).success
    ).toBe(false);
    expect(
      gmailCustomerUpdatePolicySchema.safeParse({
        ...validPolicy,
        unreviewedOption: true,
      }).success
    ).toBe(false);
  });

  it("enforces 25 total unique recipients across To and Cc", () => {
    const twentyRecipients = Array.from(
      { length: 20 },
      (_, index) => `to-${index}@example.com`
    );
    const fiveRecipients = Array.from(
      { length: 5 },
      (_, index) => `cc-${index}@example.com`
    );

    expect(
      gmailCustomerUpdatePolicySchema.safeParse({
        ...validPolicy,
        toAddresses: twentyRecipients,
        ccAddresses: fiveRecipients,
      }).success
    ).toBe(true);
    expect(
      gmailCustomerUpdatePolicySchema.safeParse({
        ...validPolicy,
        toAddresses: twentyRecipients,
        ccAddresses: [...fiveRecipients, "overflow@example.com"],
      }).success
    ).toBe(false);
    expect(
      gmailCustomerUpdatePolicySchema.safeParse({
        ...validPolicy,
        toAddresses: ["Broker@example.com"],
        ccAddresses: ["broker@example.com"],
      }).success
    ).toBe(false);
  });

  it("rejects malformed or header-injected addresses", () => {
    for (const address of [
      "not-an-email",
      "broker@example.com\r\nBcc: attacker@example.com",
    ]) {
      expect(
        gmailCustomerUpdatePolicySchema.safeParse({
          ...validPolicy,
          toAddresses: [address],
        }).success
      ).toBe(false);
    }
  });

  it("accepts only the two explicit unknown-send resolutions", () => {
    expect(
      gmailCustomerUpdateResolutionSchema.safeParse({
        deliveryId: "delivery-1",
        action: "acknowledge-sent",
      }).success
    ).toBe(true);
    expect(
      gmailCustomerUpdateResolutionSchema.safeParse({
        deliveryId: "delivery-1",
        action: "retry-anyway",
      }).success
    ).toBe(true);
    expect(
      gmailCustomerUpdateResolutionSchema.safeParse({
        deliveryId: "delivery-1",
        action: "assume-failed",
      }).success
    ).toBe(false);
  });

  it("normalizes surrounding whitespace before persistence", () => {
    expect(
      normalizeCustomerUpdateAddresses([
        " broker@example.com ",
        "\tdispatch@example.com\n",
      ])
    ).toEqual(["broker@example.com", "dispatch@example.com"]);
  });
});
