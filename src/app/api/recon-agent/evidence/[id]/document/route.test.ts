import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  withOrg: vi.fn(),
  getDocumentUrl: vi.fn(),
  isOrgNamespacedKey: vi.fn(),
  captureError: vi.fn(),
  paymentEvidenceFindFirst: vi.fn(),
  documentFindFirst: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/storage", () => ({
  getDocumentUrl: mocks.getDocumentUrl,
  isOrgNamespacedKey: mocks.isOrgNamespacedKey,
}));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));

import { GET } from "./route";

const request = new NextRequest("https://app.test/api/recon-agent/evidence/evidence-1/document");
const context = { params: Promise.resolve({ id: "evidence-1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue({ orgId: "org-a", role: "admin" });
  mocks.withOrg.mockImplementation(
    (_orgId: string, work: (tx: unknown) => unknown) => work({
      paymentEvidence: { findFirst: mocks.paymentEvidenceFindFirst },
      document: { findFirst: mocks.documentFindFirst },
    })
  );
  mocks.paymentEvidenceFindFirst.mockResolvedValue({ sourceDocumentId: "document-1" });
  mocks.documentFindFirst.mockResolvedValue({ key: "org/org-a/documents/document-1.pdf" });
  mocks.isOrgNamespacedKey.mockReturnValue(true);
  mocks.getDocumentUrl.mockResolvedValue("https://signed.example/document-1");
});

describe("GET evidence original", () => {
  it("requires an administrator before reading evidence", async () => {
    mocks.requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 })
    );

    const response = await GET(request, context);

    expect(response.status).toBe(403);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it("resolves the evidence and document inside the authenticated org", async () => {
    const response = await GET(request, context);

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://signed.example/document-1");
    expect(mocks.withOrg).toHaveBeenCalledTimes(1);
    expect(mocks.withOrg).toHaveBeenCalledWith("org-a", expect.any(Function));
    expect(mocks.paymentEvidenceFindFirst).toHaveBeenCalledWith({
      where: { orgId: "org-a", id: "evidence-1" },
      select: { sourceDocumentId: true },
    });
    expect(mocks.documentFindFirst).toHaveBeenCalledWith({
      where: { orgId: "org-a", id: "document-1" },
      select: { key: true },
    });
    expect(mocks.getDocumentUrl).toHaveBeenCalledWith(
      "org/org-a/documents/document-1.pdf",
      300
    );
  });

  it("refuses an object key outside the authenticated org namespace", async () => {
    mocks.isOrgNamespacedKey.mockReturnValue(false);

    const response = await GET(request, context);

    expect(response.status).toBe(404);
    expect(mocks.getDocumentUrl).not.toHaveBeenCalled();
    expect(mocks.captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        scope: "api.recon-agent.evidence.document.namespace",
        extra: { orgId: "org-a", evidenceId: "evidence-1" },
      })
    );
  });

  it("returns 404 when the evidence has no archived source", async () => {
    mocks.paymentEvidenceFindFirst.mockResolvedValue({ sourceDocumentId: null });

    const response = await GET(request, context);

    expect(response.status).toBe(404);
    expect(mocks.documentFindFirst).not.toHaveBeenCalled();
  });
});
