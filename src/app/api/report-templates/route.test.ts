/**
 * POST /api/report-templates — P-C.2 groupBy persistence + backward-compat.
 *
 * Asserts: (1) a summary config's groupBy is validated (whitelist) and stored;
 * (2) an unknown/forged groupBy dim is a 400; (3) a row-level save (no groupBy)
 * persists a config with NO groupBy key (backward-compatible with pre-C.2
 * templates — old rows load unchanged because the field is optional).
 *
 * Seams mirror the run route test: requireRole → session; withOrg → callback
 * with a fake tx whose reportTemplate.upsert we capture; observe swallowed.
 */
import { vi, describe, it, expect, beforeEach } from "vitest";

const session = { orgId: "org_test", role: "accountant", email: "a@t.com", userId: "u1" };
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

const upsert = vi.fn();
const findUnique = vi.fn();
const findFirst = vi.fn();
const deleteMany = vi.fn();
const logAction = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
const fakeTx = {
  reportTemplate: {
    upsert: (...a: unknown[]) => upsert(...a),
    findUnique: (...a: unknown[]) => findUnique(...a),
    findFirst: (...a: unknown[]) => findFirst(...a),
    deleteMany: (...a: unknown[]) => deleteMany(...a),
  },
};
vi.mock("@/lib/audit", () => ({ logAction: (...a: unknown[]) => logAction(...a) }));
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) =>
    fn(fakeTx),
}));

import { NextRequest } from "next/server";
import { DELETE, POST } from "./route";

function post(body: unknown) {
  return new NextRequest("http://x/api/report-templates", { method: "POST", body: JSON.stringify(body) });
}

beforeEach(() => {
  vi.clearAllMocks();
  findUnique.mockResolvedValue(null);
  findFirst.mockResolvedValue(null);
  deleteMany.mockResolvedValue({ count: 1 });
  upsert.mockImplementation(async (args: {
    create: { name: string; config: unknown };
  }) => ({
    id: "t1",
    name: args.create.name,
    config: args.create.config,
    updatedAt: new Date().toISOString(),
  }));
});

describe("groupBy persistence (summary templates)", () => {
  it("stores a whitelisted groupBy in the config", async () => {
    const res = await POST(post({
      name: "Monthly by customer",
      config: { fields: ["loadNumber"], filters: {}, groupBy: ["month", "customer"] },
    }));
    expect(res.status).toBe(200);
    const written = upsert.mock.calls[0][0] as { create: { config: { groupBy?: string[] } } };
    expect(written.create.config.groupBy).toEqual(["month", "customer"]);
    expect(logAction).toHaveBeenCalledWith(
      session,
      expect.objectContaining({
        action: "reportTemplate.save",
        entityId: "t1",
        route: "POST /api/report-templates",
      }),
      fakeTx
    );
  });

  it("dedupes a duplicated groupBy dim before persisting", async () => {
    await POST(post({ name: "n", config: { fields: ["loadNumber"], filters: {}, groupBy: ["month", "month"] } }));
    const written = upsert.mock.calls[0][0] as { create: { config: { groupBy?: string[] } } };
    expect(written.create.config.groupBy).toEqual(["month"]);
  });

  it("rejects an unknown groupBy dim with a 400 (whitelist)", async () => {
    const res = await POST(post({ name: "n", config: { fields: ["loadNumber"], filters: {}, groupBy: ["evil"] } }));
    expect(res.status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/report-templates", () => {
  it("deletes and audits the tenant-scoped template in one transaction", async () => {
    findFirst.mockResolvedValue({
      id: "t1",
      name: "Monthly AR",
      config: {
        fields: ["loadNumber", "customer"],
        filters: { driverId: "driver-secret-ish-id" },
      },
    });
    const request = new NextRequest("http://x/api/report-templates?id=t1", { method: "DELETE" });
    const response = await DELETE(request);
    expect(response.status).toBe(200);
    expect(deleteMany).toHaveBeenCalledWith({ where: { id: "t1", orgId: "org_test" } });
    expect(logAction).toHaveBeenCalledWith(
      session,
      expect.objectContaining({
        action: "reportTemplate.delete",
        entityId: "t1",
        route: "DELETE /api/report-templates",
      }),
      fakeTx
    );
    const auditPayload = JSON.stringify(logAction.mock.calls[0]?.[1]);
    expect(auditPayload).toContain("driverId");
    expect(auditPayload).not.toContain("driver-secret-ish-id");
  });

  it("does not create an audit receipt for a missing/foreign template", async () => {
    const request = new NextRequest("http://x/api/report-templates?id=foreign", { method: "DELETE" });
    const response = await DELETE(request);
    expect(response.status).toBe(404);
    expect(deleteMany).not.toHaveBeenCalled();
    expect(logAction).not.toHaveBeenCalled();
  });
});

describe("backward compatibility (row-level templates)", () => {
  it("a row-level save persists NO groupBy key (old shape preserved)", async () => {
    await POST(post({ name: "Row report", config: { fields: ["loadNumber", "status"], filters: {} } }));
    const written = upsert.mock.calls[0][0] as { create: { config: Record<string, unknown> } };
    expect(written.create.config).not.toHaveProperty("groupBy");
    expect(written.create.config.fields).toEqual(["loadNumber", "status"]);
  });

  it("an empty groupBy array persists NO groupBy key (treated as row-level)", async () => {
    await POST(post({ name: "n", config: { fields: ["loadNumber"], filters: {}, groupBy: [] } }));
    const written = upsert.mock.calls[0][0] as { create: { config: Record<string, unknown> } };
    expect(written.create.config).not.toHaveProperty("groupBy");
  });
});
