import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  session,
  requireRole,
  withOrg,
  attachRepairInvoice,
  createDocumentKey,
  putDocument,
  deleteDocument,
  isStorageConfigured,
  getDocumentUrl,
  createStorageWriteIntent,
  createStorageCleanupIntentInTx,
  resolveStorageWriteIntentInTx,
  captureError,
  calls,
  tx,
} = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "dispatcher", email: "d@example.com", userId: "user_1" };
  const tx = { claimDamageLink: { findFirst: vi.fn() } };
  const calls: string[] = [];
  const newKey = "documents/claims/org_1/2026/08/abc-invoice.pdf";
  return {
    session,
    tx,
    calls,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (t: unknown) => Promise<unknown>) => {
      calls.push("withOrg");
      return fn(tx);
    }),
    attachRepairInvoice: vi.fn(),
    createDocumentKey: vi.fn(() => newKey),
    putDocument: vi.fn(async () => { calls.push("putDocument"); return newKey; }),
    deleteDocument: vi.fn(async (key: string) => { calls.push(`deleteDocument:${key}`); }),
    isStorageConfigured: vi.fn(() => true),
    getDocumentUrl: vi.fn(async () => "https://r2.example/signed"),
    createStorageWriteIntent: vi.fn(async () => { calls.push("createStorageWriteIntent"); }),
    createStorageCleanupIntentInTx: vi.fn(async (_tx: unknown, input: { key: string }) => {
      calls.push(`createStorageCleanupIntent:${input.key}`);
    }),
    resolveStorageWriteIntentInTx: vi.fn(async (_tx: unknown, _orgId: string, key: string) => {
      calls.push(`resolveStorageWriteIntent:${key}`);
    }),
    captureError: vi.fn(),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/observe", () => ({ captureError }));
vi.mock("@/lib/claims/claim-evidence", () => ({ attachRepairInvoice }));
vi.mock("@/lib/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/storage")>();
  return { ...actual, createDocumentKey, putDocument, deleteDocument, isStorageConfigured, getDocumentUrl };
});
vi.mock("@/lib/storage-write-intent", () => ({
  createStorageWriteIntent,
  createStorageCleanupIntentInTx,
  resolveStorageWriteIntentInTx,
}));

import { NextRequest, NextResponse } from "next/server";
import { GET, POST } from "./route";

const params = { params: Promise.resolve({ id: "claim_1" }) };
const forbidden = () => NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never;
const NEW_KEY = "documents/claims/org_1/2026/08/abc-invoice.pdf";
const OLD_KEY = "documents/claims/org_1/2026/07/old-invoice.pdf";

function upload(overrides: { type?: string; size?: number; damageId?: string; expectedVersion?: string; omitExpectedVersion?: boolean } = {}) {
  const fd = new FormData();
  const bytes = new Uint8Array(overrides.size ?? 4).fill(1);
  fd.append("file", new File([bytes], "invoice.pdf", { type: overrides.type ?? "application/pdf" }));
  fd.append("damageId", overrides.damageId ?? "d1");
  if (!overrides.omitExpectedVersion) {
    fd.append("expectedVersion", overrides.expectedVersion ?? "2");
  }
  return new NextRequest("http://local/api/claims/claim_1/damages/upload", { method: "POST", body: fd });
}

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  requireRole.mockResolvedValue(session);
  isStorageConfigured.mockReturnValue(true);
  createDocumentKey.mockReturnValue(NEW_KEY);
  putDocument.mockImplementation(async () => { calls.push("putDocument"); return NEW_KEY; });
  deleteDocument.mockImplementation(async (key: string) => { calls.push(`deleteDocument:${key}`); });
  createStorageWriteIntent.mockImplementation(async () => { calls.push("createStorageWriteIntent"); });
  createStorageCleanupIntentInTx.mockImplementation(async (_tx: unknown, input: { key: string }) => {
    calls.push(`createStorageCleanupIntent:${input.key}`);
  });
  resolveStorageWriteIntentInTx.mockImplementation(async (_tx: unknown, _orgId: string, key: string) => {
    calls.push(`resolveStorageWriteIntent:${key}`);
  });
  withOrg.mockImplementation(async (_orgId: string, fn: (t: unknown) => Promise<unknown>) => {
    calls.push("withOrg");
    return fn(tx);
  });
});

describe("POST /api/claims/[id]/damages/upload", () => {
  it("orders durable intent → PUT → atomic pointer/old-cleanup/new-resolution", async () => {
    attachRepairInvoice.mockImplementation(async () => {
      calls.push("attachRepairInvoice");
      return {
        ok: true,
        link: { id: "l1" },
        version: 3,
        previousRepairInvoiceFileKey: OLD_KEY,
      };
    });
    const res = await POST(upload(), params);
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(createStorageWriteIntent).toHaveBeenCalledWith({
      orgId: "org_1",
      key: NEW_KEY,
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      surface: "claim-repair-invoice",
    });
    expect(putDocument).toHaveBeenCalledWith(
      expect.any(Buffer),
      expect.objectContaining({
        datePrefix: expect.stringMatching(/^claims\/org_1\/\d{4}\/\d{2}$/),
        key: NEW_KEY,
      })
    );
    expect(attachRepairInvoice).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      "claim_1",
      2,
      "d1",
      NEW_KEY,
      expect.anything()
    );
    expect(createStorageCleanupIntentInTx).toHaveBeenCalledWith(
      expect.anything(),
      { orgId: "org_1", key: OLD_KEY, surface: "claim-repair-invoice" }
    );
    expect(resolveStorageWriteIntentInTx).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      NEW_KEY,
      "claim-repair-invoice"
    );
    expect(deleteDocument).not.toHaveBeenCalled();
    expect(calls).toEqual([
      "createStorageWriteIntent",
      "putDocument",
      "withOrg",
      "attachRepairInvoice",
      `createStorageCleanupIntent:${OLD_KEY}`,
      `resolveStorageWriteIntent:${NEW_KEY}`,
    ]);
  });

  it("a typed writer refusal compensates the new object and leaves the intent durable", async () => {
    attachRepairInvoice.mockResolvedValue({ ok: false, refusal: { code: "link-not-found", status: 404 } });
    const res = await POST(upload(), params);
    expect(res.status).toBe(404);
    expect(deleteDocument).toHaveBeenCalledWith(NEW_KEY);
    expect(resolveStorageWriteIntentInTx).not.toHaveBeenCalled();
  });

  it("does not dispatch storage when the durable intent cannot be persisted", async () => {
    createStorageWriteIntent.mockRejectedValueOnce(new Error("intent database unavailable"));

    expect((await POST(upload(), params)).status).toBe(500);
    expect(putDocument).not.toHaveBeenCalled();
    expect(deleteDocument).not.toHaveBeenCalled();
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("refuses an internally minted key outside the tenant namespace before granting PUT authority", async () => {
    createDocumentKey.mockReturnValueOnce(
      "documents/claims/org_2/2026/08/private.pdf"
    );

    expect((await POST(upload(), params)).status).toBe(500);
    expect(createStorageWriteIntent).not.toHaveBeenCalled();
    expect(putDocument).not.toHaveBeenCalled();
    expect(deleteDocument).not.toHaveBeenCalled();
  });

  it("retains the exact intent across a lost PUT acknowledgement and attempts safe immediate cleanup", async () => {
    putDocument.mockImplementationOnce(async () => {
      calls.push("putDocument");
      throw new Error("R2 acknowledgement timed out");
    });

    expect((await POST(upload(), params)).status).toBe(500);
    expect(createStorageWriteIntent).toHaveBeenCalled();
    expect(deleteDocument).toHaveBeenCalledWith(NEW_KEY);
    expect(resolveStorageWriteIntentInTx).not.toHaveBeenCalled();
    expect(withOrg).not.toHaveBeenCalled();
    expect(calls).toEqual([
      "createStorageWriteIntent",
      "putDocument",
      `deleteDocument:${NEW_KEY}`,
    ]);
  });

  it("does not delete a live object when COMMIT succeeds but its acknowledgement is lost", async () => {
    attachRepairInvoice.mockResolvedValue({
      ok: true,
      link: { id: "l1" },
      version: 3,
      previousRepairInvoiceFileKey: OLD_KEY,
    });
    withOrg.mockImplementationOnce(async (_orgId: string, fn: (t: unknown) => Promise<unknown>) => {
      calls.push("withOrg");
      await fn(tx);
      throw new Error("database COMMIT acknowledgement lost");
    });

    expect((await POST(upload(), params)).status).toBe(500);
    expect(resolveStorageWriteIntentInTx).toHaveBeenCalled();
    expect(createStorageCleanupIntentInTx).toHaveBeenCalled();
    expect(deleteDocument).not.toHaveBeenCalled();
  });

  it("defers cleanup after any thrown receipt-transaction error and still classifies it", async () => {
    attachRepairInvoice.mockRejectedValue({ code: "P2003" });
    const res = await POST(upload(), params);
    expect(res.status).toBe(409);
    expect(deleteDocument).not.toHaveBeenCalled();
  });

  it("never turns a corrupt previous cross-org pointer into cleanup authority", async () => {
    const foreignKey = "documents/claims/org_2/2026/07/private.pdf";
    attachRepairInvoice.mockResolvedValue({
      ok: true,
      link: { id: "l1" },
      version: 3,
      previousRepairInvoiceFileKey: foreignKey,
    });

    expect((await POST(upload(), params)).status).toBe(200);
    expect(createStorageCleanupIntentInTx).not.toHaveBeenCalled();
    expect(deleteDocument).not.toHaveBeenCalled();
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        scope: "api.claims.damages.upload.replace.namespace",
        extra: { orgId: "org_1", claimId: "claim_1", damageId: "d1" },
      })
    );
  });

  it("415/413/400 validation failures happen before any durable intent or PUT", async () => {
    expect((await POST(upload({ type: "text/plain" }), params)).status).toBe(415);
    expect((await POST(upload({ size: 10 * 1024 * 1024 + 1 }), params)).status).toBe(413);
    expect((await POST(upload({ damageId: "" }), params)).status).toBe(400);
    expect((await POST(upload({ expectedVersion: "x" }), params)).status).toBe(400);
    expect((await POST(upload({ expectedVersion: "" }), params)).status).toBe(400);
    expect((await POST(upload({ omitExpectedVersion: true }), params)).status).toBe(400);
    expect(createStorageWriteIntent).not.toHaveBeenCalled();
    expect(putDocument).not.toHaveBeenCalled();
  });

  it("503 when storage is off; 403 for readonly/driver — nothing uploaded", async () => {
    isStorageConfigured.mockReturnValue(false);
    expect((await POST(upload(), params)).status).toBe(503);
    isStorageConfigured.mockReturnValue(true);
    requireRole.mockResolvedValue(forbidden());
    expect((await POST(upload(), params)).status).toBe(403);
    expect(createStorageWriteIntent).not.toHaveBeenCalled();
    expect(putDocument).not.toHaveBeenCalled();
  });
});

describe("GET /api/claims/[id]/damages/upload?damageId=", () => {
  const get = () => new NextRequest("http://local/api/claims/claim_1/damages/upload?damageId=d1");

  it("302s to a presigned URL only for a key inside THIS org's claims namespace", async () => {
    tx.claimDamageLink.findFirst.mockResolvedValue({ repairInvoiceFileKey: "documents/claims/org_1/2026/08/abc.pdf" });
    const res = await GET(get(), params);
    expect(res.status).toBe(302);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant", "readonly"]);
    expect(getDocumentUrl).toHaveBeenCalledWith("documents/claims/org_1/2026/08/abc.pdf");
  });

  it("an out-of-namespace pointer is a 404 (row-scope ≠ pointer-scope), never a redirect", async () => {
    tx.claimDamageLink.findFirst.mockResolvedValue({ repairInvoiceFileKey: "documents/claims/org_2/2026/08/abc.pdf" });
    expect((await GET(get(), params)).status).toBe(404);
    expect(getDocumentUrl).not.toHaveBeenCalled();
    tx.claimDamageLink.findFirst.mockResolvedValue({ repairInvoiceFileKey: "documents/inspections/org_1/x.png" });
    expect((await GET(get(), params)).status).toBe(404);
    tx.claimDamageLink.findFirst.mockResolvedValue(null);
    expect((await GET(get(), params)).status).toBe(404);
  });
});
