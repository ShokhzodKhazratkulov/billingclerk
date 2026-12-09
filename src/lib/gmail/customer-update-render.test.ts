import { describe, expect, it } from "vitest";
import {
  renderGmailCustomerUpdate,
  type CustomerUpdateRenderInput,
} from "@/lib/gmail/customer-update-render";

const baseInput: CustomerUpdateRenderInput = {
  organizationName: "MyTrux Carrier",
  loadId: "load-123",
  loadNumber: "LX-2048",
  status: "InTransit",
  origin: "Columbus, OH",
  destination: "Dallas, TX",
  pickupDate: new Date("2026-07-18T13:15:00.000Z"),
  promisedDeliveryDate: new Date("2026-07-20T08:00:00.000Z"),
  delayReason: null,
  includeLatestGps: true,
  latestGps: {
    id: "checkin-1",
    lat: 39.961176,
    lng: -82.998794,
    accuracy: 18.6,
    createdAt: new Date("2026-07-19T15:42:31.000Z"),
  },
};

const prohibitedClaims = /\b(?:eld|current|currently|eta)\b/i;

describe("Gmail customer-update renderer", () => {
  it("renders a deterministic factual GPS check-in with its UTC timestamp", () => {
    const first = renderGmailCustomerUpdate(baseInput);
    const second = renderGmailCustomerUpdate(baseInput);

    expect(first).toEqual(second);
    expect(first.subject).toBe("Load LX-2048: status update");
    expect(first.body).toContain(
      "Latest driver GPS check-in: 39.96118, -82.99879"
    );
    expect(first.body).toContain("Reported: 2026-07-19 15:42 UTC");
    expect(first.body).toContain("Reported accuracy: 19 meters");
    expect(first.body).toContain(
      "Map: https://maps.google.com/?q=39.961176,-82.998794"
    );
    expect(first.body).not.toMatch(prohibitedClaims);
  });

  it("states that a latest check-in is unavailable without inventing location facts", () => {
    const rendered = renderGmailCustomerUpdate({
      ...baseInput,
      latestGps: null,
    });

    expect(rendered.body).toContain(
      "Latest driver GPS check-in: not available."
    );
    expect(rendered.body).not.toContain("Reported:");
    expect(rendered.body).not.toContain("Map:");
    expect(rendered.body).not.toMatch(prohibitedClaims);
  });

  it("omits the GPS section when the policy disables it", () => {
    const rendered = renderGmailCustomerUpdate({
      ...baseInput,
      includeLatestGps: false,
    });

    expect(rendered.body).not.toContain("GPS");
    expect(rendered.body).not.toContain("Reported:");
    expect(rendered.body).not.toContain("Map:");
    expect(rendered.body).not.toMatch(prohibitedClaims);
  });

  it("renders only supplied dates and normalizes injected line breaks", () => {
    const rendered = renderGmailCustomerUpdate({
      ...baseInput,
      loadNumber: null,
      origin: "Columbus,\r\nOH",
      pickupDate: null,
      promisedDeliveryDate: null,
      delayReason: "Traffic\nreported by driver",
      includeLatestGps: false,
    });

    expect(rendered.subject).toBe("Load load-123: status update");
    expect(rendered.body).toContain("Route: Columbus, OH → Dallas, TX");
    expect(rendered.body).toContain(
      "Delay reported: Traffic reported by driver"
    );
    expect(rendered.body).not.toContain("Pickup date:");
    expect(rendered.body).not.toContain("Promised delivery date:");
  });
});
