import { beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.fn();
const deleteMany = vi.fn();
const findMany = vi.fn();
const queryRaw = vi.fn();
const financialsFindMany = vi.fn();
const upsert = vi.fn();
const logAction = vi.fn();
const captureError = vi.fn();

vi.mock("@/lib/with-org", () => ({
  withOrg: (orgId: string, fn: (tx: unknown) => unknown) => {
    expect(orgId).toBe("org1");
    return fn({
      $queryRaw: queryRaw,
      notificationLog: { create, deleteMany, findMany, upsert },
      financials: { findMany: financialsFindMany },
    });
  },
}));
vi.mock("@/lib/audit", () => ({ logAction: (...args: unknown[]) => logAction(...args) }));
vi.mock("@/lib/observe", () => ({ captureError: (...args: unknown[]) => captureError(...args) }));

import {
  claimInvoiceResend,
  readInvoiceDeliveryIndex,
  recordInvoiceDeliveryReset,
  recordInvoiceDeliverySuccess,
  releaseInvoiceResendClaim,
} from "@/lib/invoice-resend";

const actor = { orgId: "org1", userId: "u1", email: "admin@example.com", role: "admin" };

beforeEach(() => {
  vi.clearAllMocks();
  findMany.mockResolvedValue([]);
  queryRaw.mockResolvedValue([]);
  financialsFindMany.mockResolvedValue([]);
});

describe("invoice resend ledger", () => {
  it("claims one org/load/user/request key and treats a unique collision as replay", async () => {
    create.mockResolvedValueOnce({ id: "claim" });
    await expect(claimInvoiceResend("org1", "load1", "u1", "req1")).resolves.toBe(true);
    expect(create).toHaveBeenCalledWith({ data: {
      orgId: "org1", kind: "invoice-manual-resend", dedupeKey: "load1:u1:req1",
    } });

    create.mockRejectedValueOnce({ code: "P2002" });
    await expect(claimInvoiceResend("org1", "load1", "u1", "req1")).resolves.toBe(false);
  });

  it("releases exactly the caller's claim key and swallows a failed delete as fail-safe", async () => {
    deleteMany.mockResolvedValueOnce({ count: 1 });
    await expect(releaseInvoiceResendClaim("org1", "load1", "u1", "req1")).resolves.toBeUndefined();
    expect(deleteMany).toHaveBeenCalledWith({ where: {
      orgId: "org1", kind: "invoice-manual-resend", dedupeKey: "load1:u1:req1",
    } });

    deleteMany.mockRejectedValueOnce(new Error("db down"));
    await expect(releaseInvoiceResendClaim("org1", "load1", "u1", "req1")).resolves.toBeUndefined();
    expect(captureError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({
      scope: "invoice-resend.release",
    }));
  });

  it("records the success row and awaited audit in the same org transaction", async () => {
    create.mockResolvedValue({ id: "sent" });
    logAction.mockResolvedValue(undefined);
    await expect(recordInvoiceDeliverySuccess("org1", "load1", "INV-42", "req1", actor)).resolves.toBe(true);
    expect(create).toHaveBeenCalledWith({ data: {
      orgId: "org1", kind: "invoice-delivery-sent-email", dedupeKey: "load1:SU5WLTQy:req1",
    } });
    expect(logAction).toHaveBeenCalledWith(actor, {
      action: "invoice.resend",
      entityType: "Load",
      entityId: "load1",
      changes: { channel: "email", invoiceNumber: "INV-42" },
      route: "/api/invoices/resend",
    }, expect.objectContaining({ notificationLog: expect.any(Object) }));
  });

  it("returns the newest success per load from a per-identity DISTINCT ON query", async () => {
    queryRaw.mockResolvedValueOnce([
      { dedupeKey: "load1:new", createdAt: new Date("2026-07-15T14:00:00.000Z") },
      { dedupeKey: "load1:old", createdAt: new Date("2026-07-14T14:00:00.000Z") },
      { dedupeKey: "load2:req", createdAt: new Date("2026-07-13T14:00:00.000Z") },
      { dedupeKey: "malformed", createdAt: new Date("2026-07-12T14:00:00.000Z") },
    ]);
    findMany.mockResolvedValueOnce([]);
    financialsFindMany.mockResolvedValue([
      { loadId: "load1", invoiceNumber: "INV-1" },
      { loadId: "load2", invoiceNumber: "INV-2" },
    ]);
    await expect(readInvoiceDeliveryIndex("org1")).resolves.toEqual([
      { loadId: "load1", sentAt: "2026-07-15T14:00:00.000Z" },
      { loadId: "load2", sentAt: "2026-07-13T14:00:00.000Z" },
    ]);
    // The success scan is the raw DISTINCT ON query (one newest row per
    // load+identity — an org-wide newest-N window would roll active loads off);
    // the SQL itself pins the shape.
    expect(queryRaw).toHaveBeenCalledTimes(1);
    const [sqlParts, ...sqlValues] = queryRaw.mock.calls[0] as [readonly string[], ...unknown[]];
    expect(sqlParts.join("?")).toContain("DISTINCT ON");
    expect(sqlValues).toEqual(["org1", "invoice-delivery-sent-email", 1_000]);
    expect(findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
      where: { orgId: "org1", kind: "invoice-delivery-reset", dedupeKey: { in: ["load1", "load2"] } },
    }));
  });

  it("re-sorts DISTINCT ON load-order rows newest-first before the consumer scan", async () => {
    // DISTINCT ON returns load-then-identity order, NOT newest-first; without
    // the re-sort the scan would pick load1's OLD identity row first.
    queryRaw.mockResolvedValueOnce([
      { dedupeKey: "load1:SU5WLUE:r1", createdAt: new Date("2026-07-14T14:00:00.000Z") },
      { dedupeKey: "load1:SU5WLUI:r2", createdAt: new Date("2026-07-15T14:00:00.000Z") },
    ]);
    findMany.mockResolvedValueOnce([]);
    financialsFindMany.mockResolvedValue([{ loadId: "load1", invoiceNumber: "INV-B" }]);
    await expect(readInvoiceDeliveryIndex("org1")).resolves.toEqual([
      { loadId: "load1", sentAt: "2026-07-15T14:00:00.000Z" },
    ]);
  });

  it("does not carry an old invoice send date across a revert marker", async () => {
    queryRaw.mockResolvedValueOnce([
      { dedupeKey: "load1:new", createdAt: new Date("2026-07-15T14:00:00.000Z") },
      { dedupeKey: "load2:old", createdAt: new Date("2026-07-13T14:00:00.000Z") },
    ]);
    findMany.mockResolvedValueOnce([
      { dedupeKey: "load2", createdAt: new Date("2026-07-13T14:00:00.000Z") },
    ]);
    financialsFindMany.mockResolvedValue([
      { loadId: "load1", invoiceNumber: "INV-1" },
      { loadId: "load2", invoiceNumber: "INV-2" },
    ]);
    await expect(readInvoiceDeliveryIndex("org1")).resolves.toEqual([
      { loadId: "load1", sentAt: "2026-07-15T14:00:00.000Z" },
    ]);
  });

  it("rejects an old-invoice success that completes after revert and keeps only the current identity", async () => {
    queryRaw.mockResolvedValueOnce([
      { dedupeKey: "load1:SU5WLUE:old-request", createdAt: new Date("2026-07-15T15:00:00.000Z") },
      { dedupeKey: "load1:SU5WLUI:new-request", createdAt: new Date("2026-07-15T14:30:00.000Z") },
    ]);
    findMany.mockResolvedValueOnce([
      { dedupeKey: "load1", createdAt: new Date("2026-07-15T14:00:00.000Z") },
    ]);
    financialsFindMany.mockResolvedValue([{ loadId: "load1", invoiceNumber: "INV-B" }]);
    await expect(readInvoiceDeliveryIndex("org1")).resolves.toEqual([
      { loadId: "load1", sentAt: "2026-07-15T14:30:00.000Z" },
    ]);
  });

  it("upserts a mandatory per-load reset marker in the caller transaction", async () => {
    const now = new Date("2026-07-15T14:00:00.000Z");
    upsert.mockResolvedValue({ id: "reset" });
    const tx = { notificationLog: { upsert } } as never;
    await expect(recordInvoiceDeliveryReset(tx, "org1", "load1", now)).resolves.toBeUndefined();
    expect(upsert).toHaveBeenCalledWith({
      where: { orgId_kind_dedupeKey: { orgId: "org1", kind: "invoice-delivery-reset", dedupeKey: "load1" } },
      create: { orgId: "org1", kind: "invoice-delivery-reset", dedupeKey: "load1", createdAt: now },
      update: { createdAt: now },
    });
  });

  it("captures an unexpected success-ledger failure without claiming success", async () => {
    create.mockRejectedValueOnce(new Error("ledger unavailable"));
    await expect(recordInvoiceDeliverySuccess("org1", "load1", "INV-42", "req1", actor)).resolves.toBe(false);
    expect(captureError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({
      scope: "invoice-delivery.record",
    }));
  });
});
