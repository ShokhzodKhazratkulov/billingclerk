import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  session,
  calls,
  requireRole,
  isStorageConfigured,
  createDocumentKey,
  putDocument,
  deleteDocument,
  createStorageWriteIntent,
  validateComplianceShape,
  withOrg,
  attachPoliceReport,
  readAccident,
  captureError,
} = vi.hoisted(() => {
  const session = {
    orgId: "org_1",
    role: "dispatcher",
    email: "dispatcher@example.com",
    userId: "user_1",
  };
  const calls: string[] = [];
  return {
    session,
    calls,
    requireRole: vi.fn(async () => session),
    isStorageConfigured: vi.fn(() => true),
    createDocumentKey: vi.fn(),
    putDocument: vi.fn(),
    deleteDocument: vi.fn(),
    createStorageWriteIntent: vi.fn(),
    validateComplianceShape: vi.fn(),
    withOrg: vi.fn(),
    attachPoliceReport: vi.fn(),
    readAccident: vi.fn(),
    captureError: vi.fn(),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/storage")>();
  return {
    ...actual,
    isStorageConfigured,
    createDocumentKey,
    putDocument,
    deleteDocument,
  };
});
vi.mock("@/lib/storage-write-intent", () => ({ createStorageWriteIntent }));
vi.mock("@/lib/compliance/write", () => ({ validateComplianceShape }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/accidents/write", () => ({ attachPoliceReport }));
vi.mock("@/lib/accidents/read", () => ({ readAccident }));
vi.mock("@/lib/observe", () => ({ captureError }));

import { NextRequest, NextResponse } from "next/server";
import { POST } from "./route";

const NEW_KEY =
  "documents/compliance-docs/org_1/2026/08/accident-report.pdf";
const ctx = { params: Promise.resolve({ id: "acc_1" }) };

function uploadRequest(
  file: File | null = new File(["pdf-bytes"], "accident-report.pdf", {
    type: "application/pdf",
  }),
  expectedVersion: string | null = "3"
) {
  const form = new FormData();
  if (file) form.set("file", file);
  if (expectedVersion !== null) form.set("expectedVersion", expectedVersion);
  return new NextRequest(
    "http://local/api/safety/accidents/acc_1/police-report",
    { method: "POST", body: form }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  requireRole.mockResolvedValue(session);
  isStorageConfigured.mockReturnValue(true);
  createDocumentKey.mockReturnValue(NEW_KEY);
  validateComplianceShape.mockImplementation(() => {
    calls.push("validateComplianceShape");
    return { ok: true, docClass: "Filing" };
  });
  createStorageWriteIntent.mockImplementation(async () => {
    calls.push("createStorageWriteIntent");
  });
  putDocument.mockImplementation(async () => {
    calls.push("putDocument");
    return NEW_KEY;
  });
  deleteDocument.mockImplementation(async (key: string) => {
    calls.push(`deleteDocument:${key}`);
  });
  withOrg.mockImplementation(
    async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => {
      calls.push("withOrg");
      return fn({});
    }
  );
  attachPoliceReport.mockImplementation(async () => {
    calls.push("attachPoliceReport");
    return {
      ok: true,
      accident: { id: "acc_1", version: 4 },
      version: { id: "version_1", filename: "accident-report.pdf" },
    };
  });
  readAccident.mockResolvedValue({
    id: "acc_1",
    accidentNumber: "ACC-2026-0001",
    version: 4,
  });
});

describe("POST /api/safety/accidents/[id]/police-report", () => {
  it("pins write roles; a refused role never parses or writes the file", async () => {
    requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never
    );
    expect((await POST(uploadRequest(), ctx)).status).toBe(403);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(validateComplianceShape).not.toHaveBeenCalled();
    expect(createStorageWriteIntent).not.toHaveBeenCalled();
    expect(putDocument).not.toHaveBeenCalled();
  });

  it("503s before any storage work when object storage is disabled", async () => {
    isStorageConfigured.mockReturnValue(false);
    expect((await POST(uploadRequest(), ctx)).status).toBe(503);
    expect(createStorageWriteIntent).not.toHaveBeenCalled();
    expect(putDocument).not.toHaveBeenCalled();
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("400s malformed multipart fields before intent, PUT or tenant work", async () => {
    const cases = [
      uploadRequest(null),
      uploadRequest(undefined, null),
      uploadRequest(undefined, ""),
      uploadRequest(undefined, "-1"),
      uploadRequest(undefined, "1.5"),
      uploadRequest(undefined, " 2"),
      uploadRequest(undefined, "0x10"),
      uploadRequest(undefined, "1e3"),
      uploadRequest(undefined, "01"),
      uploadRequest(
        new File(["x"], "malware.exe", {
          type: "application/x-msdownload",
        })
      ),
      uploadRequest(
        new File(
          [new Uint8Array(10 * 1024 * 1024 + 1)],
          "oversize.pdf",
          { type: "application/pdf" }
        )
      ),
    ];
    for (const request of cases) {
      expect((await POST(request, ctx)).status).toBe(400);
    }
    expect(validateComplianceShape).not.toHaveBeenCalled();
    expect(createStorageWriteIntent).not.toHaveBeenCalled();
    expect(putDocument).not.toHaveBeenCalled();
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("allows exactly 300 filename characters and refuses 301 before the intent/PUT", async () => {
    const tooLong = new File(["x"], `${"a".repeat(297)}.pdf`, {
      type: "application/pdf",
    });
    const refused = await POST(uploadRequest(tooLong), ctx);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({
      error: "filename-too-long",
      max: 300,
    });
    expect(createStorageWriteIntent).not.toHaveBeenCalled();
    expect(putDocument).not.toHaveBeenCalled();

    const boundary = new File(["x"], `${"a".repeat(296)}.pdf`, {
      type: "application/pdf",
    });
    expect((await POST(uploadRequest(boundary), ctx)).status).toBe(200);
    expect(putDocument).toHaveBeenCalledTimes(1);
  });

  it("validates the internal catalog before minting the durable intent and PUT", async () => {
    validateComplianceShape.mockImplementationOnce(() => {
      calls.push("validateComplianceShape");
      return {
        ok: false,
        refusal: { code: "unknown-category", status: 400 },
      };
    });
    const response = await POST(uploadRequest(), ctx);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "unknown-category" });
    expect(calls).toEqual(["validateComplianceShape"]);
    expect(createStorageWriteIntent).not.toHaveBeenCalled();
    expect(putDocument).not.toHaveBeenCalled();
  });

  it("happy path mints an org-scoped key, persists intent before PUT, then attaches through one transaction", async () => {
    const response = await POST(uploadRequest(), ctx);
    expect(response.status).toBe(200);
    expect(createDocumentKey).toHaveBeenCalledWith({
      filename: "accident-report.pdf",
      datePrefix: expect.stringMatching(
        /^compliance-docs\/org_1\/\d{4}\/\d{2}$/
      ),
    });
    expect(createStorageWriteIntent).toHaveBeenCalledWith({
      orgId: "org_1",
      key: NEW_KEY,
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      surface: "accident-police-report",
    });
    expect(putDocument).toHaveBeenCalledWith(
      expect.any(Buffer),
      expect.objectContaining({
        filename: "accident-report.pdf",
        contentType: "application/pdf",
        key: NEW_KEY,
      })
    );
    expect(attachPoliceReport).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      "acc_1",
      3,
      { fileKey: NEW_KEY, filename: "accident-report.pdf" },
      expect.objectContaining({
        session,
        route: "POST /api/safety/accidents/[id]/police-report",
      })
    );
    expect(readAccident).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      "acc_1"
    );
    expect(deleteDocument).not.toHaveBeenCalled();
    expect(calls).toEqual([
      "validateComplianceShape",
      "createStorageWriteIntent",
      "putDocument",
      "withOrg",
      "attachPoliceReport",
    ]);
    expect(await response.json()).toEqual({
      accident: {
        id: "acc_1",
        accidentNumber: "ACC-2026-0001",
        version: 4,
      },
      version: { id: "version_1", filename: "accident-report.pdf" },
    });
  });

  it("compensates the new object on every typed writer refusal", async () => {
    for (const refusal of [
      { code: "not-found", status: 404 },
      {
        code: "stale-version",
        status: 409,
        detail: { currentVersion: 7 },
      },
      { code: "archived", status: 409 },
      { code: "slot-conflict", status: 409 },
      { code: "unknown-category", status: 400 },
    ]) {
      attachPoliceReport.mockResolvedValueOnce({ ok: false, refusal });
      const response = await POST(uploadRequest(), ctx);
      expect(response.status, refusal.code).toBe(refusal.status);
      expect(await response.json()).toMatchObject({
        error: refusal.code,
        ...refusal.detail,
      });
    }
    expect(deleteDocument).toHaveBeenCalledTimes(5);
    expect(deleteDocument).toHaveBeenCalledWith(NEW_KEY);
  });

  it("retains the exact intent and compensates after an ambiguous PUT acknowledgement failure", async () => {
    putDocument.mockImplementationOnce(async () => {
      calls.push("putDocument");
      throw new Error("R2 acknowledgement timed out");
    });
    expect((await POST(uploadRequest(), ctx)).status).toBe(500);
    expect(createStorageWriteIntent).toHaveBeenCalled();
    expect(deleteDocument).toHaveBeenCalledWith(NEW_KEY);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("never dispatches PUT or cleanup if the durable intent cannot be persisted", async () => {
    createStorageWriteIntent.mockRejectedValueOnce(
      new Error("intent database unavailable")
    );
    expect((await POST(uploadRequest(), ctx)).status).toBe(500);
    expect(putDocument).not.toHaveBeenCalled();
    expect(deleteDocument).not.toHaveBeenCalled();
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("defers cleanup after transaction dispatch for deadlock and lost-COMMIT acknowledgement", async () => {
    attachPoliceReport.mockRejectedValueOnce(
      Object.assign(new Error("deadlock detected"), { code: "40P01" })
    );
    expect((await POST(uploadRequest(), ctx)).status).toBe(503);
    expect(deleteDocument).not.toHaveBeenCalled();

    attachPoliceReport.mockResolvedValueOnce({
      ok: true,
      accident: { id: "acc_1", version: 4 },
      version: { id: "version_1", filename: "accident-report.pdf" },
    });
    withOrg.mockImplementationOnce(
      async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => {
        await fn({});
        throw new Error("database COMMIT acknowledgement lost");
      }
    );
    expect((await POST(uploadRequest(), ctx)).status).toBe(500);
    expect(deleteDocument).not.toHaveBeenCalled();
  });

  it("maps a post-PUT catalog CHECK race to 422 without deleting a possibly committed receipt", async () => {
    attachPoliceReport.mockRejectedValueOnce({ code: "23514" });
    const response = await POST(uploadRequest(), ctx);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: "catalog-changed" });
    expect(deleteDocument).not.toHaveBeenCalled();
  });
});
