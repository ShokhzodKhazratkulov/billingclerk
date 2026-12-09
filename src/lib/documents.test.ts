import { vi, describe, it, expect, beforeEach } from "vitest";

/**
 * D1 document substrate — documents.ts. Covers the two seams:
 *   parsedGrossCentsOrNull — the money-boundary derivation (C-5): a usable gross
 *     → cents, absent/unreadable/zero → NULL (NEVER 0 for unknown). Uses REAL
 *     money.ts (toCentsStrict) — the same conversion ingest.ts settles with.
 *   uploadDocumentBytes — best-effort R2 write: null when storage is off or the
 *     write throws (never blocks load creation); sha256 of the stored bytes.
 *   createDocumentRow — inserts via the caller's tx (thin passthrough asserted).
 *
 * storage.ts is mocked so no real R2/network is touched; money.ts + content-hash.ts
 * are REAL (pure logic under test). captureError is a spy (best-effort swallow).
 */
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

const putDocument = vi.fn();
const deleteDocument = vi.fn();
const isStorageConfigured = vi.fn();
const createDocumentKey = vi.fn(
  ({ filename, datePrefix }: { filename?: string; datePrefix: string }) =>
    `documents/${datePrefix}/pending-${filename ?? "document"}`
);
vi.mock("@/lib/storage", () => ({
  createDocumentKey: (opts: unknown) =>
    createDocumentKey(
      opts as { filename?: string; datePrefix: string }
    ),
  putDocument: (...a: unknown[]) => putDocument(...a),
  deleteDocument: (...a: unknown[]) => deleteDocument(...a),
  isStorageConfigured: () => isStorageConfigured(),
  isOrgNamespacedKey: (key: string, orgId: string) => key.startsWith(`documents/${orgId}/`),
}));

const createStorageWriteIntent = vi.fn();
const resolveStorageWriteIntentInTx = vi.fn();
vi.mock("@/lib/storage-write-intent", () => ({
  createStorageWriteIntent: (input: unknown) =>
    createStorageWriteIntent(input),
  resolveStorageWriteIntentInTx: (...args: unknown[]) =>
    resolveStorageWriteIntentInTx(...args),
}));

import {
  parsedGrossCentsOrNull,
  uploadDocumentBytes,
  createDocumentRow,
  cleanupUploadedDocument,
} from "./documents";
import { sha256Hex } from "./content-hash";

beforeEach(() => {
  vi.clearAllMocks();
  createStorageWriteIntent.mockResolvedValue(undefined);
  resolveStorageWriteIntentInTx.mockResolvedValue(undefined);
});

/** The `data` payload of a create spy's first call (the row Prisma would insert). */
function firstCallData(spy: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const call = spy.mock.calls[0] as [unknown] | undefined;
  return (call![0] as { data: Record<string, unknown> }).data;
}

describe("parsedGrossCentsOrNull — money boundary (C-5)", () => {
  it("converts a usable positive dollar amount to integer cents", () => {
    expect(parsedGrossCentsOrNull(1850.5)).toBe(185050);
    expect(parsedGrossCentsOrNull("1200")).toBe(120000);
    expect(parsedGrossCentsOrNull("$1,250.50")).toBe(125050);
  });

  it("returns NULL (never 0) for an ABSENT gross", () => {
    expect(parsedGrossCentsOrNull(null)).toBeNull();
    expect(parsedGrossCentsOrNull(undefined)).toBeNull();
    expect(parsedGrossCentsOrNull("")).toBeNull();
  });

  it("returns NULL (never 0) for a PRESENT zero — '$0' is bad extraction, not a real load", () => {
    expect(parsedGrossCentsOrNull(0)).toBeNull();
    expect(parsedGrossCentsOrNull("0")).toBeNull();
  });

  it("returns NULL for an UNREADABLE value (no prefix-parse rescue of a misextracted date/unit)", () => {
    // toCentsStrict throws on these (numeric end-to-end required); we soften to NULL.
    expect(parsedGrossCentsOrNull("12-15-2026")).toBeNull();
    expect(parsedGrossCentsOrNull("1200 USD / 2 cars")).toBeNull();
    expect(parsedGrossCentsOrNull("N/A")).toBeNull();
  });

  it("returns NULL for a negative amount (never a settlement-valid value)", () => {
    expect(parsedGrossCentsOrNull(-50)).toBeNull();
  });
});

describe("uploadDocumentBytes — best-effort R2 write", () => {
  const bytes = Buffer.from("rate-con-pdf-bytes");

  it("returns null when storage is unconfigured (never blocks the load)", async () => {
    isStorageConfigured.mockReturnValue(false);
    const res = await uploadDocumentBytes(bytes, { orgId: "org1", filename: "rc.pdf" });
    expect(res).toBeNull();
    expect(putDocument).not.toHaveBeenCalled();
  });

  it("returns null (swallows) when the R2 write throws — a storage outage never fails ingest", async () => {
    isStorageConfigured.mockReturnValue(true);
    putDocument.mockRejectedValue(new Error("R2 down"));
    const res = await uploadDocumentBytes(bytes, { orgId: "org1", filename: "rc.pdf" });
    expect(res).toBeNull();
    expect(createStorageWriteIntent.mock.invocationCallOrder[0]).toBeLessThan(
      putDocument.mock.invocationCallOrder[0]
    );
    // A failed/ambiguous PUT keeps the durable intent for the stale reconciler.
    expect(resolveStorageWriteIntentInTx).not.toHaveBeenCalled();
  });

  it("returns key + sha256(stored bytes) + sizeBytes on success", async () => {
    isStorageConfigured.mockReturnValue(true);
    putDocument.mockResolvedValue("documents/org1/2026/07/uuid-rc.pdf");
    const res = await uploadDocumentBytes(bytes, { orgId: "org1", filename: "rc.pdf", contentType: "application/pdf" });
    expect(res).toEqual({
      key: "documents/org1/2026/07/uuid-rc.pdf",
      sha256: sha256Hex(bytes), // same fingerprint the caller writes to Load.contentHash
      sizeBytes: bytes.length,
    });
  });

  it("namespaces the key by orgId/YYYY/MM (isOrgNamespacedKey compatibility)", async () => {
    isStorageConfigured.mockReturnValue(true);
    putDocument.mockResolvedValue("k");
    await uploadDocumentBytes(bytes, { orgId: "org1", filename: "rc.pdf" });
    const opts = putDocument.mock.calls[0][1] as { datePrefix: string };
    expect(opts.datePrefix).toMatch(/^org1\/\d{4}\/\d{2}$/);
  });

  it("retains an uncertain PUT key and compensates a remote commit when acknowledgement times out", async () => {
    isStorageConfigured.mockReturnValue(true);
    const controller = new AbortController();
    const cleanupController = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValueOnce(controller.signal)
      .mockReturnValueOnce(cleanupController.signal);
    const remoteKeys = new Set<string>();
    putDocument.mockImplementation(
      async (_bytes: Buffer, opts: { key: string; signal: AbortSignal }) => {
        // Model S3 accepting the object before the response stalls.
        remoteKeys.add(opts.key);
        return new Promise<string>((_resolve, reject) => {
          opts.signal.addEventListener("abort", () => reject(opts.signal.reason), { once: true });
        });
      }
    );
    deleteDocument.mockImplementation(async (key: string) => {
      remoteKeys.delete(key);
    });

    const pending = uploadDocumentBytes(bytes, { orgId: "org1", filename: "rc.pdf" });
    await vi.waitFor(() => expect(putDocument).toHaveBeenCalledTimes(1));
    controller.abort(new Error("R2 deadline"));

    try {
      await expect(pending).resolves.toBeNull();
      expect(timeout).toHaveBeenNthCalledWith(1, 15_000);
      expect(timeout).toHaveBeenNthCalledWith(2, 5_000);
      const intendedKey = createDocumentKey.mock.results[0]?.value as string;
      expect(deleteDocument).toHaveBeenCalledWith(
        intendedKey,
        cleanupController.signal
      );
      expect(remoteKeys.size).toBe(0);
      expect(createStorageWriteIntent).toHaveBeenCalledWith({
        orgId: "org1",
        key: intendedKey,
        sha256: sha256Hex(bytes),
      });
      expect(resolveStorageWriteIntentInTx).not.toHaveBeenCalled();
    } finally {
      timeout.mockRestore();
    }
  });
});

describe("cleanupUploadedDocument — compensating R2 delete", () => {
  const uploaded = {
    key: "documents/org1/2026/07/uuid-rc.pdf",
    sha256: "a".repeat(64),
    sizeBytes: 42,
  };

  it("deletes a failed-receipt upload in the same org namespace", async () => {
    deleteDocument.mockResolvedValue(undefined);
    await expect(cleanupUploadedDocument(uploaded, "org1")).resolves.toBe(true);
    expect(deleteDocument).toHaveBeenCalledWith(
      uploaded.key,
      expect.any(AbortSignal)
    );
  });

  it("keeps cleanup failure observable and never throws over the 503 response", async () => {
    deleteDocument.mockRejectedValue(new Error("R2 unavailable"));
    await expect(cleanupUploadedDocument(uploaded, "org1")).resolves.toBe(false);
    const { captureError } = await import("@/lib/observe");
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ scope: "documents.cleanup.failed" })
    );
  });

  it("refuses to delete a key outside the caller's namespace", async () => {
    await expect(cleanupUploadedDocument({ ...uploaded, key: "documents/other/x" }, "org1"))
      .resolves.toBe(false);
    expect(deleteDocument).not.toHaveBeenCalled();
  });
});

describe("createDocumentRow — thin tx insert", () => {
  it("passes the mapped fields through to tx.document.create and returns the id", async () => {
    const create = vi.fn(async () => ({ id: "doc1" }));
    const tx = { document: { create } } as unknown as Parameters<typeof createDocumentRow>[0];
    const out = await createDocumentRow(tx, {
      orgId: "org1",
      key: "documents/org1/2026/07/uuid-rc.pdf",
      sha256: "abc",
      source: "web-upload",
      mime: "application/pdf",
      sizeBytes: 42,
      filename: "rc.pdf",
      loadId: null,
      parsedData: { grossRate: 1200 },
      parsedGrossCents: 120000,
      needsReview: true,
      uploadedById: "u1",
    });
    expect(out).toEqual({ id: "doc1" });
    const data = firstCallData(create);
    expect(data).toMatchObject({
      orgId: "org1",
      key: "documents/org1/2026/07/uuid-rc.pdf",
      sha256: "abc",
      source: "web-upload",
      loadId: null,
      parsedGrossCents: 120000,
      needsReview: true,
      uploadedById: "u1",
    });
    expect(resolveStorageWriteIntentInTx).toHaveBeenCalledWith(
      tx,
      "org1",
      "documents/org1/2026/07/uuid-rc.pdf"
    );
  });

  it("defaults absent optional fields to null / false (never undefined-into-a-column)", async () => {
    const create = vi.fn(async () => ({ id: "doc2" }));
    const tx = { document: { create } } as unknown as Parameters<typeof createDocumentRow>[0];
    await createDocumentRow(tx, { orgId: "org1", key: "k", sha256: "h", source: "telegram" });
    const data = firstCallData(create);
    expect(data.mime).toBeNull();
    expect(data.sizeBytes).toBeNull();
    expect(data.filename).toBeNull();
    expect(data.loadId).toBeNull();
    expect(data.parsedGrossCents).toBeNull();
    expect(data.needsReview).toBe(false);
    expect(data.uploadedById).toBeNull();
    // No snapshot passed → the JSON column key is omitted (not set to undefined).
    expect("parsedData" in data).toBe(false);
    // No kind passed → the column key is OMITTED so the DB DEFAULT 'evidence' applies
    // (fail-safe — never undefined-into-a-NOT-NULL column, never a false comparand).
    expect("kind" in data).toBe(false);
  });

  it("stamps an explicit kind='ratecon' through to the create data (ingest surfaces)", async () => {
    const create = vi.fn(async () => ({ id: "doc3" }));
    const tx = { document: { create } } as unknown as Parameters<typeof createDocumentRow>[0];
    await createDocumentRow(tx, { orgId: "org1", key: "k", sha256: "h", source: "telegram", kind: "ratecon" });
    expect(firstCallData(create).kind).toBe("ratecon");
  });

  it("stamps an explicit kind='evidence' through (a declared 'Other evidence' attach)", async () => {
    const create = vi.fn(async () => ({ id: "doc4" }));
    const tx = { document: { create } } as unknown as Parameters<typeof createDocumentRow>[0];
    await createDocumentRow(tx, { orgId: "org1", key: "k", sha256: "h", source: "manual-attach", kind: "evidence" });
    expect(firstCallData(create).kind).toBe("evidence");
  });
});
