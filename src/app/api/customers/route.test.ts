import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, requireOrgSession, withOrg, tx, logAction } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "admin", email: "a@example.com", userId: "user_1" };
  const tx = {
    customer: {
      deleteMany: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
      findFirst: vi.fn(),
    },
    orgConfig: { findUnique: vi.fn() },
  };
  return {
    session,
    tx,
    requireRole: vi.fn(async () => session),
    requireOrgSession: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    logAction: vi.fn(async () => undefined),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/require-auth", () => ({ requireOrgSession }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/customer", () => ({ customerARRollup: vi.fn() }));

import { NextRequest } from "next/server";
import { DELETE, PATCH, POST } from "./route";

/**
 * SAF-4a (R1-F3, C-28 instance D-2026-0829-6): DELETE /api/customers had no
 * FK mapping and a comment asserting "no FK RESTRICT to catch here" — false
 * since P6 (Order.customer is composite Restrict) and doubly false now that
 * Claim.customer is Restrict. A contact with history is a typed 409.
 */
const del = (id: string) =>
  new NextRequest("http://local/api/customers", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (t: unknown) => Promise<unknown>) => fn(tx));
  tx.orgConfig.findUnique.mockResolvedValue(null);
  tx.customer.create.mockResolvedValue({ id: "cus_new", name: "New Broker", requiredInvoiceDocs: [] });
  tx.customer.updateMany.mockResolvedValue({ count: 1 });
  tx.customer.findFirst.mockResolvedValue({ id: "cus_1", name: "Broker", requiredInvoiceDocs: [] });
});

describe("DELETE /api/customers", () => {
  it("deletes an unreferenced contact (200) and audits; 404 when nothing matched in-org", async () => {
    tx.customer.deleteMany.mockResolvedValue({ count: 1 });
    expect((await DELETE(del("cus_1"))).status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin"]);
    expect(logAction).toHaveBeenCalledTimes(1);
    tx.customer.deleteMany.mockResolvedValue({ count: 0 });
    expect((await DELETE(del("cus_other"))).status).toBe(404);
  });

  it("a FK violation from Order.customer or Claim.customer (mocked P2003) is a 409 with the history message, never a 500", async () => {
    tx.customer.deleteMany.mockRejectedValue({ code: "P2003", message: 'violates foreign key constraint "Claim_orgId_customerId_fkey"' });
    const res = await DELETE(del("cus_1"));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "This contact has order or claim history and can't be deleted. Keep it, or void the claims first." });
    tx.customer.deleteMany.mockRejectedValue({ code: "23503", message: 'update or delete on table "Customer" violates RESTRICT setting of foreign key constraint "Order_orgId_customerId_fkey"' });
    expect((await DELETE(del("cus_1"))).status).toBe(409);
  });

  it("an unrelated error is still a 500", async () => {
    tx.customer.deleteMany.mockRejectedValue(new Error("boom"));
    expect((await DELETE(del("cus_1"))).status).toBe(500);
  });
});

describe("POST /api/customers invoice-document defaults", () => {
  const create = (body: unknown) => new NextRequest("http://local/api/customers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  it("applies invoice.defaultRequiredDocs when the request omits the field", async () => {
    tx.orgConfig.findUnique.mockResolvedValue({ value: '["signed-bol"]' });
    const response = await POST(create({ name: "New Broker" }));
    expect(response.status).toBe(200);
    expect(tx.customer.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ requiredInvoiceDocs: ["signed-bol"] }),
    }));
  });

  it("an explicit empty array opts this customer out of the org default", async () => {
    tx.orgConfig.findUnique.mockResolvedValue({ value: '["signed-bol"]' });
    await POST(create({ name: "New Broker", requiredInvoiceDocs: [] }));
    expect(tx.customer.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ requiredInvoiceDocs: [] }),
    }));
  });

  it("rejects an unknown required-doc code at the API edge", async () => {
    const response = await POST(create({ name: "New Broker", requiredInvoiceDocs: ["magic-paper"] }));
    expect(response.status).toBe(400);
    expect(tx.customer.create).not.toHaveBeenCalled();
  });

  it.each(["", "abc", "$25,000"])(
    "rejects non-cent credit-limit payload %j before writing",
    async (creditLimitCents) => {
      const response = await POST(create({ name: "New Broker", creditLimitCents }));
      expect(response.status).toBe(400);
      expect(tx.customer.create).not.toHaveBeenCalled();
    },
  );

  it("preserves null versus zero at the cents API boundary", async () => {
    await POST(create({ name: "New Broker", creditLimitCents: 0 }));
    expect(tx.customer.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ creditLimitCents: 0 }),
    }));
    await POST(create({ name: "New Broker", creditLimitCents: null }));
    expect(tx.customer.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ creditLimitCents: null }),
    }));
  });
});

describe("PATCH /api/customers invoice-document requirements", () => {
  const update = (body: unknown) => new NextRequest("http://local/api/customers", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  it("persists a validated closed-vocabulary requirement", async () => {
    tx.customer.findFirst.mockResolvedValue({
      id: "cus_1",
      name: "Broker",
      requiredInvoiceDocs: ["rate-con"],
    });
    const response = await PATCH(update({ id: "cus_1", requiredInvoiceDocs: ["rate-con"] }));
    expect(response.status).toBe(200);
    expect(tx.customer.updateMany).toHaveBeenCalledWith({
      where: { id: "cus_1", orgId: "org_1" },
      data: { requiredInvoiceDocs: ["rate-con"] },
    });
  });

  it("rejects an unknown requirement before the database write", async () => {
    const response = await PATCH(update({ id: "cus_1", requiredInvoiceDocs: ["magic-paper"] }));
    expect(response.status).toBe(400);
    expect(tx.customer.updateMany).not.toHaveBeenCalled();
  });

  it("leaves requirements untouched when the PATCH omits the field", async () => {
    const response = await PATCH(update({ id: "cus_1", phone: "555-0100" }));
    expect(response.status).toBe(200);
    expect(tx.customer.updateMany).toHaveBeenCalledWith({
      where: { id: "cus_1", orgId: "org_1" },
      data: { phone: "555-0100" },
    });
  });

  it.each(["", "abc", "$25,000"])(
    "rejects non-cent credit-limit PATCH payload %j before writing",
    async (creditLimitCents) => {
      const response = await PATCH(update({ id: "cus_1", creditLimitCents }));
      expect(response.status).toBe(400);
      expect(tx.customer.updateMany).not.toHaveBeenCalled();
    },
  );

  it("writes integer cents without coercion", async () => {
    await PATCH(update({ id: "cus_1", creditLimitCents: 2_500_025 }));
    expect(tx.customer.updateMany).toHaveBeenCalledWith({
      where: { id: "cus_1", orgId: "org_1" },
      data: { creditLimitCents: 2_500_025 },
    });
  });
});
