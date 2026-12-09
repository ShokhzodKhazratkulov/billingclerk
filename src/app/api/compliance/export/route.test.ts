import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import JSZip from "jszip";

const {
  session,
  requireRole,
  driverFindFirst,
  transaction,
  logAction,
  getDocumentStream,
  isOrgNamespacedKey,
  captureError,
  withOrg,
  listSlotsWithCurrentVersion,
} = vi.hoisted(() => {
  const session = {
    orgId: "org_1",
    role: "admin",
    email: "admin@example.com",
    userId: "user_1",
  };
  const driverFindFirst = vi.fn();
  const transaction = { driver: { findFirst: driverFindFirst } };
  return {
    session,
    requireRole: vi.fn(async () => session),
    driverFindFirst,
    transaction,
    logAction: vi.fn(async () => undefined),
    getDocumentStream: vi.fn(),
    isOrgNamespacedKey: vi.fn(
      (key: string, orgId: string, segment: string) =>
        key.startsWith(`documents/${segment}/${orgId}/`) && !key.includes("..")
    ),
    captureError: vi.fn(),
    withOrg: vi.fn(
      async (_orgId: string, fn: (tx: typeof transaction) => Promise<unknown>) => fn(transaction)
    ),
    listSlotsWithCurrentVersion: vi.fn(),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/storage", () => ({ getDocumentStream, isOrgNamespacedKey }));
vi.mock("@/lib/observe", () => ({ captureError }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/compliance/doc-current", () => ({ listSlotsWithCurrentVersion }));

import { NextRequest, NextResponse } from "next/server";
import { GET } from "./route";

function request(query = "driverId=drv_1") {
  return new NextRequest(`http://local/api/compliance/export?${query}`, {
    headers: { "user-agent": "vitest" },
  });
}

/** One ComplianceDoc slot with its current version — the shape
 *  listSlotsWithCurrentVersion returns. */
function slot(
  id: string,
  category: string,
  fileKey: string | null = null
) {
  return {
    id: `doc_${id}`,
    category,
    docClass: "Document",
    currentVersion: {
      id,
      filename: `${id}.pdf`,
      fileKey,
      expiresOn: new Date("2026-08-01T00:00:00.000Z"),
      issuedOn: new Date("2026-01-01T00:00:00.000Z"),
      notes: null,
      createdAt: new Date("2026-07-01T00:00:00.000Z"),
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  driverFindFirst.mockResolvedValue({ id: "drv_1", name: "Alex Driver" });
  listSlotsWithCurrentVersion.mockResolvedValue([]);
  logAction.mockResolvedValue(undefined);
  getDocumentStream.mockResolvedValue(Readable.from(Buffer.from("file-bytes")));
  isOrgNamespacedKey.mockImplementation(
    (key: string, orgId: string, segment: string) =>
      key.startsWith(`documents/${segment}/${orgId}/`) && !key.includes("..")
  );
});

describe("GET /api/compliance/export", () => {
  it("role-gates before validation, DB, and storage", async () => {
    requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never
    );
    const response = await GET(request(""));
    expect(response.status).toBe(403);
    expect(requireRole).toHaveBeenCalledWith(["admin", "accountant"]);
    expect(withOrg).not.toHaveBeenCalled();
    expect(getDocumentStream).not.toHaveBeenCalled();
  });

  it("rejects a missing driver id before tenant access", async () => {
    const response = await GET(request(""));
    expect(response.status).toBe(400);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("returns the same 404 for missing and cross-org drivers", async () => {
    driverFindFirst.mockResolvedValue(null);
    const response = await GET(request());
    expect(response.status).toBe(404);
    expect(getDocumentStream).not.toHaveBeenCalled();
    expect(listSlotsWithCurrentVersion).not.toHaveBeenCalled();
  });

  it("scopes the driver lookup and the spine read to the session org", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(withOrg).toHaveBeenCalledWith("org_1", expect.any(Function));
    expect(driverFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "drv_1", orgId: "org_1" } })
    );
    expect(listSlotsWithCurrentVersion).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      { type: "Driver", id: "drv_1" }
    );
  });

  it("validates every pointer before making the first storage call", async () => {
    listSlotsWithCurrentVersion.mockResolvedValue([
      slot("good", "CDL", "documents/compliance-docs/org_1/good.pdf"),
      slot("bad", "MedicalCard", "documents/compliance-docs/org_2/private.pdf"),
    ]);
    const response = await GET(request());
    expect(response.status).toBe(404);
    expect(isOrgNamespacedKey).toHaveBeenCalledTimes(2);
    expect(getDocumentStream).not.toHaveBeenCalled();
    expect(logAction).not.toHaveBeenCalled();
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        extra: { orgId: "org_1", driverId: "drv_1", documentId: "bad" },
      })
    );
    expect(JSON.stringify(captureError.mock.calls)).not.toContain("org_2/private.pdf");
  });

  it("awaits the audit write before returning the archive", async () => {
    let releaseAudit: (() => void) | undefined;
    logAction.mockImplementationOnce(
      () => new Promise<undefined>((resolve) => {
        releaseAudit = () => resolve(undefined);
      })
    );
    let settled = false;
    const responsePromise = GET(request()).then((response) => {
      settled = true;
      return response;
    });
    await vi.waitFor(() => expect(logAction).toHaveBeenCalled());
    await Promise.resolve();
    expect(settled).toBe(false);
    releaseAudit?.();
    const response = await responsePromise;
    expect(response.status).toBe(200);
    expect(logAction).toHaveBeenCalledWith(
      session,
      expect.objectContaining({
        action: "compliance.dotPackage.request",
        entityType: "Driver",
        entityId: "drv_1",
      }),
      transaction
    );
  });

  it("returns a streamed ZIP with safe private-download headers", async () => {
    driverFindFirst.mockResolvedValue({ id: "drv/1", name: 'Alex\r\n"Driver' });
    listSlotsWithCurrentVersion.mockResolvedValue([
      slot("doc_1", "CDL", "documents/compliance-docs/org_1/doc_1.pdf"),
    ]);
    const response = await GET(request("driverId=drv%2F1"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="dot-audit-Alex___Driver-drv_1.zip"'
    );
    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    await expect(zip.file("manifest.csv")?.async("string")).resolves.toContain("doc_1");
    expect(getDocumentStream).toHaveBeenCalledWith(
      "documents/compliance-docs/org_1/doc_1.pdf"
    );
  });

  // R-5 mitigation (spec §14): the package's failure mode is an EMPTY ZIP with
  // a 200, because "zero documents" and "zero rows to read" are the same
  // response shape. Assert the ZIP actually contains one packaged entry per
  // current version carrying a fileKey — never leave this to the self-smoke.
  it("R-5: the ZIP contains one packaged file per current version with a fileKey — never a silent empty package", async () => {
    listSlotsWithCurrentVersion.mockResolvedValue([
      slot("v_cdl", "CDL", "documents/compliance-docs/org_1/v_cdl.pdf"),
      slot("v_med", "MedicalCard", "documents/compliance-docs/org_1/v_med.pdf"),
      slot("v_meta", "Insurance", null), // metadata-only: no packaged file, still in the manifest
    ]);
    const response = await GET(request());
    expect(response.status).toBe(200);
    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    const packaged = Object.keys(zip.files).filter(
      (name) => name.startsWith("documents/") && !zip.files[name].dir
    );
    expect(packaged).toHaveLength(2); // one per fileKey-bearing version, not zero
    const manifest = await zip.file("manifest.csv")?.async("string");
    expect(manifest).toContain("v_cdl");
    expect(manifest).toContain("v_med");
    expect(manifest).toContain("v_meta");
  });

  it("destroys already-open streams and returns a generic 500 on acquisition failure", async () => {
    const first = Readable.from(Buffer.from("first"));
    const destroy = vi.spyOn(first, "destroy");
    listSlotsWithCurrentVersion.mockResolvedValue([
      slot("one", "CDL", "documents/compliance-docs/org_1/one.pdf"),
      slot("two", "MedicalCard", "documents/compliance-docs/org_1/two.pdf"),
    ]);
    getDocumentStream
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(new Error("storage secret detail"));
    const response = await GET(request());
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "Failed to build DOT package" });
    expect(destroy).toHaveBeenCalled();
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ scope: "api.compliance.export.GET" })
    );
  });
});
