import { describe, expect, it } from "vitest";
import {
  buildCustomerUpdatePreview,
  canRetryCustomerUpdate,
  customerUpdatePolicyInput,
  formatCustomerUpdateInstant,
  initialCustomerUpdateForm,
  isCustomerUpdateForbidden,
  type CustomerUpdateFormState,
} from "@/components/load-customer-updates-state";
import type { GmailCustomerUpdatePolicyDto } from "@/lib/gmail/customer-update-types";

const policy = {
  id: "policy-a",
  loadId: "load-a",
  gmailConnectionId: "old-connection",
  enabled: false,
  toAddresses: ["saved@test.example"],
  ccAddresses: ["copy@test.example"],
  intervalMinutes: 240,
  inTransitOnly: false,
  suppressWhenDelayed: false,
  includeLatestGps: false,
  attachRateConfirmations: true,
  nextRunAt: null,
  attentionCode: null,
  attentionAt: null,
  settingsVersion: 3,
  updatedAt: "2026-07-19T12:00:00.000Z",
} satisfies GmailCustomerUpdatePolicyDto;

describe("customer update form state", () => {
  it("prefills the customer and first Active send-capable account", () => {
    expect(
      initialCustomerUpdateForm({
        policy: null,
        customerEmail: " broker@test.example ",
        connections: [
          { id: "read-only", status: "Active", canSend: false },
          { id: "expired", status: "ReauthRequired", canSend: true },
          { id: "sender", status: "Active", canSend: true },
        ],
      })
    ).toMatchObject({
      gmailConnectionId: "sender",
      to: "broker@test.example",
      intervalMinutes: 120,
      inTransitOnly: true,
      suppressWhenDelayed: true,
      includeLatestGps: true,
    });
  });

  it("preserves a saved policy and emits the exact versioned PUT body", () => {
    const form = initialCustomerUpdateForm({
      policy,
      customerEmail: "ignored@test.example",
      connections: [],
    });
    expect(form).toMatchObject({
      gmailConnectionId: "old-connection",
      to: "saved@test.example",
      cc: "copy@test.example",
      intervalMinutes: 240,
    });
    expect(customerUpdatePolicyInput(form, true, 3)).toEqual({
      gmailConnectionId: "old-connection",
      enabled: true,
      toAddresses: ["saved@test.example"],
      ccAddresses: ["copy@test.example"],
      intervalMinutes: 240,
      inTransitOnly: false,
      suppressWhenDelayed: false,
      includeLatestGps: false,
      attachRateConfirmations: true,
      settingsVersion: 3,
    });
  });

  it("authorizes an Unknown retry only through the policy's original mailbox", () => {
    expect(
      canRetryCustomerUpdate(
        { gmailConnectionId: policy.gmailConnectionId },
        policy,
        [
          { id: "different-active", status: "Active", canSend: true },
          {
            id: policy.gmailConnectionId,
            status: "ReauthRequired",
            canSend: true,
          },
        ]
      )
    ).toBe(false);
    expect(
      canRetryCustomerUpdate(
        { gmailConnectionId: policy.gmailConnectionId },
        policy,
        [
          { id: "different-active", status: "Active", canSend: true },
          {
            id: policy.gmailConnectionId,
            status: "Active",
            canSend: true,
          },
        ]
      )
    ).toBe(true);
    expect(
      canRetryCustomerUpdate(
        { gmailConnectionId: "historical-mailbox" },
        policy,
        [
          {
            id: "historical-mailbox",
            status: "Active",
            canSend: true,
          },
        ]
      )
    ).toBe(false);
  });

  it("previews deterministic facts and labels GPS as last-reported", () => {
    const form: CustomerUpdateFormState = {
      gmailConnectionId: "conn-a",
      to: "broker@test.example",
      cc: "",
      intervalMinutes: 120,
      inTransitOnly: true,
      suppressWhenDelayed: true,
      includeLatestGps: true,
      attachRateConfirmations: false,
    };
    const preview = buildCustomerUpdatePreview(
      {
        id: "load-a",
        loadNumber: "LD-42",
        status: "InTransit",
        origin: "Dallas, TX",
        destination: "Miami, FL",
        pickupDate: "2026-07-18",
        promisedDeliveryDate: "2026-07-21",
        delayReason: null,
      },
      form
    );

    expect(preview.subject).toBe("Load LD-42: status update");
    expect(preview.lines).toEqual([
      "Here is the latest update for load LD-42.",
      "Status: In Transit",
      "Route: Dallas, TX → Miami, FL",
      "Pickup date: 2026-07-18",
      "Promised delivery date: 2026-07-21",
    ]);
    expect(preview.gps).toContain("Last-reported driver GPS");
    expect(preview.gps).toContain("reported timestamp");
    expect(JSON.stringify(preview).toLowerCase()).not.toContain("current location");
    expect(JSON.stringify(preview).toLowerCase()).not.toContain("eld");
  });

  it("does not preview a delayed send when the policy suppresses delays", () => {
    const preview = buildCustomerUpdatePreview(
      {
        id: "load-a",
        loadNumber: null,
        status: "Pending",
        origin: null,
        destination: null,
        pickupDate: null,
        promisedDeliveryDate: null,
        delayReason: "Weather",
      },
      {
        gmailConnectionId: "conn-a",
        to: "broker@test.example",
        cc: "",
        intervalMinutes: 60,
        inTransitOnly: true,
        suppressWhenDelayed: true,
        includeLatestGps: false,
        attachRateConfirmations: false,
      }
    );

    expect(preview.schedule).toContain("No email is eligible now");
    expect(preview.schedule).toContain("a delay is reported");
    expect(preview.lines).not.toContain("Delay reported: Weather");
  });

  it("formats UTC instants and recognizes server-authoritative denials", () => {
    expect(formatCustomerUpdateInstant("2026-07-19T12:34:00.000Z")).toBe(
      "Jul 19, 2026, 12:34 PM UTC"
    );
    expect(isCustomerUpdateForbidden(new Error("Forbidden"))).toBe(true);
    expect(isCustomerUpdateForbidden(new Error("Network error"))).toBe(false);
  });
});
