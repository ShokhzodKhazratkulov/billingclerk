import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  actor: {
    orgId: "org_1",
    role: "dispatcher",
    email: "dispatch@example.com",
    userId: "user_1",
  },
  requireOrgSession: vi.fn(),
  withOrg: vi.fn(),
  readCustomerCreditFactsTx: vi.fn(),
}));

vi.mock("@/lib/require-auth", () => ({ requireOrgSession: mocks.requireOrgSession }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/credit-limit-server", () => ({
  readCustomerCreditFactsTx: mocks.readCustomerCreditFactsTx,
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { GET } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOrgSession.mockResolvedValue(mocks.actor);
  mocks.withOrg.mockImplementation(
    async (_orgId: string, fn: (tx: unknown) => unknown) => fn({ marker: "tx" }),
  );
});

describe("GET /api/customers/:id/credit-limit", () => {
  it("reads the requested customer only inside the actor org", async () => {
    const facts = {
      customerId: "cus_1",
      limitCents: 100_000,
      exposureCents: 90_000,
      mode: "warn",
      asOf: "2026-09-01T12:00:00.000Z",
    };
    mocks.readCustomerCreditFactsTx.mockResolvedValueOnce(facts);
    const response = await GET(new Request("http://local"), {
      params: Promise.resolve({ id: "cus_1" }),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(facts);
    expect(mocks.withOrg).toHaveBeenCalledWith("org_1", expect.any(Function));
    expect(mocks.readCustomerCreditFactsTx).toHaveBeenCalledWith(
      { marker: "tx" },
      "org_1",
      "cus_1",
    );
  });

  it("withholds a missing or cross-tenant customer as 404", async () => {
    mocks.readCustomerCreditFactsTx.mockResolvedValueOnce(null);
    const response = await GET(new Request("http://local"), {
      params: Promise.resolve({ id: "other-org-customer" }),
    });
    expect(response.status).toBe(404);
  });
});
