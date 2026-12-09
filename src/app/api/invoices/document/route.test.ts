import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  actor: { orgId: "org_1", role: "admin", email: "a@example.com", userId: "u_1" },
  requireOrgSession: vi.fn(),
  readInvoiceForLoad: vi.fn(),
}));

vi.mock("@/lib/require-auth", () => ({ requireOrgSession: mocks.requireOrgSession }));
vi.mock("@/lib/invoice-read", () => ({ readInvoiceForLoad: mocks.readInvoiceForLoad }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { NextRequest } from "next/server";
import { GET } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOrgSession.mockResolvedValue(mocks.actor);
  mocks.readInvoiceForLoad.mockResolvedValue({
    status: "ok",
    vm: { invoiceNumber: "INV-1", factorAssignment: { name: "DB Factor" } },
  });
});

describe("GET /api/invoices/document factor authority", () => {
  it("ignores a client factorId and asks the shared server reader only for org + load", async () => {
    const response = await GET(new NextRequest(
      "http://local/api/invoices/document?loadId=load_1&factorId=attacker_factor",
    ));
    expect(response.status).toBe(200);
    expect(mocks.readInvoiceForLoad).toHaveBeenCalledWith("org_1", "load_1");
    expect(mocks.readInvoiceForLoad).toHaveBeenCalledTimes(1);
  });
});
