import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connections: vi.fn(),
  workspace: vi.fn(),
  save: vi.fn(),
  resolve: vi.fn(),
}));

vi.mock("@/lib/hooks/use-gmail", () => ({
  useGmailConnections: (...args: unknown[]) => mocks.connections(...args),
}));

vi.mock("@/lib/hooks/use-gmail-customer-updates", () => ({
  useGmailCustomerUpdates: (...args: unknown[]) => mocks.workspace(...args),
  useSaveGmailCustomerUpdates: (...args: unknown[]) => mocks.save(...args),
  useResolveGmailCustomerUpdate: (...args: unknown[]) => mocks.resolve(...args),
}));

vi.mock("@/components/kit/toast", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

import {
  CustomerUpdateDeliveryHistory,
  LoadCustomerUpdates,
} from "@/components/load-customer-updates";
import type { GmailCustomerUpdateDeliveryDto } from "@/lib/gmail/customer-update-types";

const load = {
  id: "load-a",
  loadNumber: "LD-42",
  status: "InTransit",
  origin: "Dallas, TX",
  destination: "Miami, FL",
  pickupDate: "2026-07-18",
  promisedDeliveryDate: "2026-07-21",
  delayReason: null,
  customer: {
    id: "customer-a",
    name: "Broker",
    contactName: null,
    email: "broker@test.example",
    phone: null,
    mcNumber: null,
    address: null,
    status: "Active",
  },
};

const unknownDelivery = {
  id: "delivery-a",
  gmailConnectionId: "connection-a",
  gmailConnectionEmail: "carrier@example.com",
  status: "Unknown",
  scheduledFor: "2026-07-19T12:00:00.000Z",
  toAddresses: ["broker@test.example"],
  ccAddresses: [],
  subject: "Load LD-42: status update",
  body: "Status: In Transit",
  sourceCheckinAt: "2026-07-19T11:45:00.000Z",
  attachmentCount: 1,
  attempts: 1,
  lastErrorCode: "send_outcome_unknown",
  gmailMessageId: null,
  gmailThreadId: null,
  sentAt: null,
  resolution: null,
  resolvedAt: null,
  createdAt: "2026-07-19T12:00:00.000Z",
} satisfies GmailCustomerUpdateDeliveryDto;

describe("LoadCustomerUpdates", () => {
  it("stays collapsed and performs no Gmail or workspace reads initially", () => {
    const html = renderToStaticMarkup(
      createElement(LoadCustomerUpdates, { load, canManage: true })
    );

    expect(html).toContain("Smart Customer Updates");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("Truthful Email Preview");
    expect(mocks.workspace).not.toHaveBeenCalled();
    expect(mocks.connections).not.toHaveBeenCalled();
  });

  it("renders explicit Unknown resolution risk and reported GPS timestamp", () => {
    const html = renderToStaticMarkup(
      createElement(CustomerUpdateDeliveryHistory, {
        deliveries: [unknownDelivery],
        resolving: false,
        canRetry: () => false,
        onResolve: vi.fn(),
      })
    );

    expect(html).toContain("The email may already have been sent");
    expect(html).toContain("Retrying can send a duplicate");
    expect(html).toContain("Acknowledge as Sent");
    expect(html).toContain("Retry Anyway");
    expect(html).toContain(
      "Last-reported driver GPS: Jul 19, 2026, 11:45 AM UTC"
    );
    expect(html.toLowerCase()).not.toContain("current location");
    expect(html.toLowerCase()).not.toContain("eld");
    expect(html).not.toContain(unknownDelivery.body);
  });

  it("does not offer mutation actions when delivery history is read-only", () => {
    const html = renderToStaticMarkup(
      createElement(CustomerUpdateDeliveryHistory, {
        deliveries: [unknownDelivery],
        resolving: false,
        canRetry: () => true,
        onResolve: vi.fn(),
        canResolve: false,
      })
    );

    expect(html).toContain("must resolve this delivery");
    expect(html).not.toContain("Acknowledge as Sent");
    expect(html).not.toContain("Retry Anyway");
  });
});
