import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const session = { orgId: "org-1", userId: "user-1", email: "ops@example.com", role: "admin" };
const mocks = vi.hoisted(() => ({
  requireOrgSession: vi.fn(),
  requireRole: vi.fn(),
  list: vi.fn(),
  create: vi.fn(),
  mutate: vi.fn(),
  logAction: vi.fn(),
}));

vi.mock("@/lib/require-auth", () => ({ requireOrgSession: mocks.requireOrgSession }));
vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_orgId: string, callback: (tx: object) => unknown) => callback({})),
}));
vi.mock("@/lib/audit", () => ({ logAction: mocks.logAction }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/revenue/accessorials", async () => {
  const actual = await vi.importActual<typeof import("@/lib/revenue/accessorials")>(
    "@/lib/revenue/accessorials",
  );
  return {
    ...actual,
    listLoadAccessorials: mocks.list,
    createLoadAccessorial: mocks.create,
    mutateLoadAccessorial: mocks.mutate,
  };
});
import { GET, POST } from "./route";

const params = Promise.resolve({ id: "load-1" });
const row = {
  id: "acc-1",
  loadId: "load-1",
  kind: "detention",
  amountCents: 25_000,
  billable: true,
  brokerApproved: false,
  voidedAt: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOrgSession.mockResolvedValue(session);
  mocks.requireRole.mockResolvedValue(session);
  mocks.list.mockResolvedValue([row]);
  mocks.create.mockResolvedValue(row);
  mocks.mutate.mockResolvedValue({ ...row, brokerApproved: true });
  mocks.logAction.mockResolvedValue(undefined);
});

describe("GET /api/loads/[id]/accessorials", () => {
  it("lists only through the authenticated org scope", async () => {
    const response = await GET(
      new NextRequest("http://local/api/loads/load-1/accessorials"),
      { params },
    );
    expect(response.status).toBe(200);
    expect(mocks.list).toHaveBeenCalledWith({}, "org-1", "load-1");
    expect(await response.json()).toEqual({ accessorials: [row] });
  });
});

describe("POST /api/loads/[id]/accessorials", () => {
  it("pins the money-write role gate, delegates create, and audits cents", async () => {
    const body = { action: "create", kind: "detention", amount: "250.00", billable: true };
    const response = await POST(
      new NextRequest("http://local/api/loads/load-1/accessorials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params },
    );
    expect(response.status).toBe(201);
    expect(mocks.requireRole).toHaveBeenCalledWith(["owner", "admin", "dispatcher", "accountant"]);
    expect(mocks.create).toHaveBeenCalledWith({}, "org-1", "load-1", body);
    expect(mocks.logAction).toHaveBeenCalledWith(
      session,
      expect.objectContaining({
        action: "load.accessorial.create",
        entityId: "acc-1",
        changes: expect.objectContaining({ after: expect.objectContaining({ amountCents: 25_000 }) }),
      }),
      {},
    );
  });

  it("delegates approval with the authenticated role, never a client role", async () => {
    const body = { action: "approve", accessorialId: "acc-1", approvalReference: "email 9/1" };
    const response = await POST(
      new NextRequest("http://local/api/loads/load-1/accessorials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, role: "owner" }),
      }),
      { params },
    );
    expect(response.status).toBe(200);
    expect(mocks.mutate).toHaveBeenCalledWith(
      {},
      "org-1",
      "load-1",
      "admin",
      expect.objectContaining(body),
    );
  });
});
