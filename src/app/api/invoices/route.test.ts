import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireRole = vi.fn();
const createInvoice = vi.fn();

vi.mock("@/lib/require-role", () => ({ requireRole: (...args: unknown[]) => requireRole(...args) }));
vi.mock("@/lib/invoice", () => ({ createInvoice: (...args: unknown[]) => createInvoice(...args) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { POST } from "./route";

const session = { orgId: "org_1", userId: "user_1", email: "billing@example.com", role: "accountant" };
const post = (body: unknown) => new NextRequest("http://test/api/invoices", {
  method: "POST",
  body: JSON.stringify(body),
  headers: { "content-type": "application/json" },
});

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
});

describe("POST /api/invoices batch", () => {
  it("keeps the existing billing role gate", async () => {
    requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    expect((await POST(post({ loadIds: ["l1"] }))).status).toBe(403);
    expect(createInvoice).not.toHaveBeenCalled();
  });

  it("caps the batch at 50 before any invoice write", async () => {
    const response = await POST(post({ loadIds: Array.from({ length: 51 }, (_, i) => `l${i}`) }));
    expect(response.status).toBe(400);
    expect(createInvoice).not.toHaveBeenCalled();
  });

  it("double-submit is idempotent: the second batch skips existing invoices", async () => {
    const invoiced = new Set<string>();
    createInvoice.mockImplementation(async (loadId: string) => {
      if (invoiced.has(loadId)) return { ok: true, created: false, loadId, invoiceNumber: `INV-${loadId}` };
      invoiced.add(loadId);
      return { ok: true, created: true, loadId, invoiceNumber: `INV-${loadId}` };
    });

    const first = await (await POST(post({ loadIds: ["l1", "l2", "l1"] }))).json();
    const second = await (await POST(post({ loadIds: ["l1", "l2"] }))).json();

    expect(first).toMatchObject({ created: 2, skipped: 0 });
    expect(first.results).toHaveLength(2); // duplicate request ids are deduped
    expect(second).toMatchObject({ created: 0, skipped: 2 });
    expect(second.results.map((item: { reason: string }) => item.reason)).toEqual([
      "already invoiced",
      "already invoiced",
    ]);
  });
});

describe("POST /api/invoices document gate", () => {
  it("surfaces the typed server refusal when the API is called directly (C-2)", async () => {
    createInvoice.mockResolvedValue({
      ok: false,
      reason: "missing_invoice_docs",
      missingDocs: ["signed-bol"],
      message: "Load L-1 — Missing signed BOL before invoicing.",
    });

    const response = await POST(post({ loadId: "load1" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "Load L-1 — Missing signed BOL before invoicing.",
      code: "missing_invoice_docs",
      missingDocs: ["signed-bol"],
    });
    expect(createInvoice).toHaveBeenCalledWith("load1", "org_1", session);
  });
});
