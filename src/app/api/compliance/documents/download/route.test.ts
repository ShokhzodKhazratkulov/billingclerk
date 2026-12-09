import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  session,
  requireRole,
  withOrg,
  getDocumentUrl,
  isOrgNamespacedKey,
  complianceDocVersionFindFirst,
} = vi.hoisted(() => {
  const session = {
    orgId: "org_1",
    role: "admin",
    email: "admin@example.com",
    userId: "user_1",
  };
  const complianceDocVersionFindFirst = vi.fn();
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) =>
      fn({ complianceDocVersion: { findFirst: complianceDocVersionFindFirst } })
    ),
    getDocumentUrl: vi.fn(),
    isOrgNamespacedKey: vi.fn(() => true),
    complianceDocVersionFindFirst,
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/storage", () => ({ getDocumentUrl, isOrgNamespacedKey }));

import { NextRequest, NextResponse } from "next/server";
import { GET } from "./route";

function getRequest(query: string) {
  return new NextRequest(`http://local/api/compliance/documents/download${query}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  isOrgNamespacedKey.mockReturnValue(true);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ complianceDocVersion: { findFirst: complianceDocVersionFindFirst } })
  );
});

describe("GET /api/compliance/documents/download", () => {
  it("a driver-role session is refused 403 and never reaches the resolver (C2/L2-F2)", async () => {
    requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never);
    const res = await GET(getRequest("?versionId=v_1"));
    expect(res.status).toBe(403);
    expect(complianceDocVersionFindFirst).not.toHaveBeenCalled();
  });

  it("400s with no versionId", async () => {
    const res = await GET(getRequest(""));
    expect(res.status).toBe(400);
  });

  it("404s when the version has no row or no attached file", async () => {
    complianceDocVersionFindFirst.mockResolvedValue(null);
    const res = await GET(getRequest("?versionId=v_missing"));
    expect(res.status).toBe(404);
    expect(getDocumentUrl).not.toHaveBeenCalled();
  });

  it("404s + captures an alarm when the pointer is outside the org namespace (audit #1)", async () => {
    complianceDocVersionFindFirst.mockResolvedValue({ fileKey: "documents/compliance-docs/org_2/x.pdf" });
    isOrgNamespacedKey.mockReturnValue(false);
    const res = await GET(getRequest("?versionId=v_1"));
    expect(res.status).toBe(404);
    expect(getDocumentUrl).not.toHaveBeenCalled();
  });

  it("302-redirects to a presigned URL on the happy path", async () => {
    complianceDocVersionFindFirst.mockResolvedValue({ fileKey: "documents/compliance-docs/org_1/x.pdf" });
    getDocumentUrl.mockResolvedValue("https://signed.example/x.pdf");
    const res = await GET(getRequest("?versionId=v_1"));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://signed.example/x.pdf");
    // R1-F2/R2-2: pin the exact role list — "driver" must never appear.
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant", "readonly"]);
  });
});
