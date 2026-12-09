import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => {
  const events: string[] = [];
  return {
    events,
    takeAdvisoryXactLock: vi.fn(async () => { events.push("lock"); }),
    creditExposureCents: vi.fn(async () => {
      events.push("exposure");
      return 90_000;
    }),
  };
});
vi.mock("@/lib/advisory-lock", () => ({
  takeAdvisoryXactLock: mocks.takeAdvisoryXactLock,
}));
vi.mock("@/lib/customer", () => ({
  creditExposureCents: mocks.creditExposureCents,
}));

import { evaluateCustomerCreditForLoadTx } from "./credit-limit-server";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.events.length = 0;
});

describe("serialized customer credit evaluation", () => {
  it("takes the per-customer lock before every deciding fact read", async () => {
    const tx = {
      customer: { findFirst: vi.fn(async () => {
        mocks.events.push("customer");
        return { id: "cus1", creditLimitCents: 100_000 };
      }) },
      orgConfig: { findUnique: vi.fn(async () => {
        mocks.events.push("mode");
        return { value: "block" };
      }) },
    };
    const result = await evaluateCustomerCreditForLoadTx(tx as never, {
      orgId: "org1",
      customerId: "cus1",
      newLoadCents: 50_000,
    });
    expect(mocks.events).toEqual(["lock", "customer", "mode", "exposure"]);
    expect(mocks.takeAdvisoryXactLock).toHaveBeenCalledWith(
      tx,
      "customer-credit:org1:cus1",
    );
    expect(result).toMatchObject({ verdict: "block", overByCents: 40_000 });
  });
});
