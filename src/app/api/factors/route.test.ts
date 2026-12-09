import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const actor = { orgId: "org_1", role: "admin", email: "a@example.com", userId: "u_1" };
  return {
    actor,
    requireOrgSession: vi.fn(async () => actor),
    requireRole: vi.fn(async () => actor),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: object) => unknown) => fn({})),
    listFactors: vi.fn(async () => []),
    createFactor: vi.fn(async () => ({ id: "factor_1", name: "Factor One" })),
    updateFactor: vi.fn(async () => ({ id: "factor_1", name: "Factor One" })),
  };
});

vi.mock("@/lib/require-auth", () => ({ requireOrgSession: mocks.requireOrgSession }));
vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/factoring/factors", () => ({
  FactorError: class FactorError extends Error {},
  listFactors: mocks.listFactors,
  createFactor: mocks.createFactor,
  updateFactor: mocks.updateFactor,
}));
vi.mock("@/lib/client-ip", () => ({ clientIp: vi.fn(() => "127.0.0.1") }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { NextRequest } from "next/server";
import { GET, PATCH, POST } from "./route";

function json(method: string, body: unknown, query = "") {
  return new NextRequest(`http://local/api/factors${query}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => vi.clearAllMocks());

describe("/api/factors", () => {
  it("lists inside the resolved org without exposing a caller-selected tenant", async () => {
    const response = await GET(new NextRequest("http://local/api/factors?archived=1"));
    expect(response.status).toBe(200);
    expect(mocks.withOrg).toHaveBeenCalledWith("org_1", expect.any(Function));
    expect(mocks.listFactors).toHaveBeenCalledWith(expect.anything(), "org_1", true);
  });

  it("pins factor master writes to admin and delegates validated input", async () => {
    const response = await POST(json("POST", { name: "Factor One", feePercent: 3 }));
    expect(response.status).toBe(201);
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin"]);
    expect(mocks.createFactor).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      { name: "Factor One", feePercent: 3 },
      expect.objectContaining({ actor: mocks.actor }),
    );
  });

  it("refuses client storage keys on create and update before the writer", async () => {
    expect((await POST(json("POST", {
      name: "Factor One",
      noaStampFileKey: "documents/factors/org_other/private.png",
    }))).status).toBe(400);
    expect((await PATCH(json("PATCH", {
      id: "factor_1",
      noaStampFileKey: "documents/factors/org_other/private.png",
    }))).status).toBe(400);
    expect(mocks.createFactor).not.toHaveBeenCalled();
    expect(mocks.updateFactor).not.toHaveBeenCalled();
  });
});
