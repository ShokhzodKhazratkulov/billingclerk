import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const actor = {
    orgId: "org_1",
    role: "admin",
    email: "admin@example.com",
    userId: "user_1",
  };
  const tx = {
    orgConfig: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
    },
  };
  return {
    actor,
    tx,
    requireOrgSession: vi.fn(async () => actor),
    requireRole: vi.fn(async () => actor),
    withOrg: vi.fn(async (_orgId: string, fn: (client: unknown) => unknown) => fn(tx)),
    logActionCritical: vi.fn(async () => undefined),
  };
});

vi.mock("@/lib/require-auth", () => ({ requireOrgSession: mocks.requireOrgSession }));
vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: mocks.logActionCritical }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/client-ip", () => ({ clientIp: vi.fn(() => "127.0.0.1") }));

import { NextRequest } from "next/server";
import { CREDIT_LIMIT_MODE_KEY } from "@/lib/credit-limit";
import { GET, PATCH } from "./route";

function patch(body: unknown) {
  return new NextRequest("http://local/api/settings/credit-limit", {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "User-Agent": "vitest" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.tx.orgConfig.findUnique.mockResolvedValue(null);
  mocks.tx.orgConfig.upsert.mockResolvedValue({});
});

describe("GET /api/settings/credit-limit", () => {
  it("defaults absent or poisoned storage to warn within the actor org", async () => {
    mocks.tx.orgConfig.findUnique.mockResolvedValueOnce({ value: "poisoned" });
    const response = await GET();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ mode: "warn" });
    expect(mocks.withOrg).toHaveBeenCalledWith("org_1", expect.any(Function));
  });
});

describe("PATCH /api/settings/credit-limit", () => {
  it("allows only admins, stores a closed-vocabulary mode, and audits in the same transaction", async () => {
    mocks.tx.orgConfig.findUnique.mockResolvedValueOnce({ value: "warn" });
    const response = await PATCH(patch({ mode: "block" }));
    expect(response.status).toBe(200);
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin"]);
    expect(mocks.tx.orgConfig.upsert).toHaveBeenCalledWith({
      where: { orgId_key: { orgId: "org_1", key: CREDIT_LIMIT_MODE_KEY } },
      create: {
        orgId: "org_1",
        key: CREDIT_LIMIT_MODE_KEY,
        value: "block",
        isSecret: false,
      },
      update: { value: "block", isSecret: false },
    });
    expect(mocks.logActionCritical).toHaveBeenCalledWith(
      mocks.actor,
      expect.objectContaining({
        action: "credit_limit.mode.update",
        changes: { before: { mode: "warn" }, after: { mode: "block" } },
      }),
      mocks.tx,
    );
  });

  it.each([
    { mode: "hard-block" },
    { mode: "block", clientOverride: true },
  ])("rejects an invalid or widened payload %# before writing", async (body) => {
    const response = await PATCH(patch(body));
    expect(response.status).toBe(400);
    expect(mocks.tx.orgConfig.upsert).not.toHaveBeenCalled();
  });
});
