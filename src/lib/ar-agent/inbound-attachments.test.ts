import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash } from "node:crypto";

/**
 * D2 — inbound broker-reply attachment capture. Two units under test:
 *
 *  1. parseAttachments — the DEFENSIVE parser. Attachment handling must NEVER
 *     throw for ANY input (a throw would 500 the webhook post-parse and trigger a
 *     Resend retry storm), and must reject anything that isn't a usable, in-scope
 *     attachment: the null/primitive/non-array family, metadata-only entries (no
 *     inline base64), the wrong mime, and oversized decodes.
 *
 *  2. persistReplyAttachments — best-effort persistence AFTER the ingest tx.
 *     Dedupes on (orgId, brokerReplyId, sha256) so a webhook REDELIVERY never
 *     creates duplicate Document rows (C-7), skips on a storage-off (null upload),
 *     and never throws (a bad row is captured + skipped, the rest proceed).
 */

// ── Fake Document store + withOrg seam (declared before importing the SUT) ─────
interface DocRow {
  id: string;
  orgId: string;
  brokerReplyId: string | null;
  sha256: string;
  key: string;
  source: string;
  [k: string]: unknown;
}
let documents: DocRow[];
let idSeq: number;
/** When set, the NEXT createDocumentRow (document.create) throws it — proves one
 *  bad row is skipped, never fatal, and never rolls back the others. */
let failNextDocCreate: Error | null;

const fakeTx = {
  document: {
    findFirst: async ({
      where,
    }: {
      where: { orgId: string; brokerReplyId?: string | null; sha256?: string };
    }) => {
      return (
        documents.find(
          (d) =>
            d.orgId === where.orgId &&
            (where.brokerReplyId === undefined || d.brokerReplyId === where.brokerReplyId) &&
            (where.sha256 === undefined || d.sha256 === where.sha256)
        ) ?? null
      );
    },
    create: async ({ data }: { data: Record<string, unknown> }) => {
      if (failNextDocCreate) {
        const e = failNextDocCreate;
        failNextDocCreate = null;
        throw e;
      }
      const row: DocRow = { id: `doc_${idSeq++}`, ...(data as object) } as DocRow;
      documents.push(row);
      return { id: row.id };
    },
  },
  // `createDocumentRow` clears the storage write-intent cursor in the SAME
  // tenant transaction as the Document receipt
  // (documents.ts -> resolveStorageWriteIntentInTx -> agentCursor.deleteMany).
  // This suite deliberately exercises the REAL createDocumentRow, so the fake tx
  // has to model every model it touches.
  //
  // Omitting it does NOT surface as a missing-model error: the TypeError is
  // thrown AFTER the Document row is pushed, and persistReplyAttachments wraps
  // each attachment in a best-effort catch (so one bad attachment can never 500
  // a webhook post-commit). The result is a silent undercount — rows exist,
  // `created` stays 0 — which is exactly the shape this suite's three failures
  // took. Production is unaffected: a real Prisma TransactionClient has
  // agentCursor.
  agentCursor: {
    deleteMany: async () => ({ count: 0 }),
  },
};

vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) => fn(fakeTx),
}));
// db is imported transitively by inbound.ts; stub it so importing the SUT is safe.
vi.mock("@/lib/db", () => ({ default: {} }));

/** uploadDocumentBytes seam — returns a fake stored key unless `uploadReturnsNull`
 *  (storage off / write failure). We keep the REAL createDocumentRow so its
 *  brokerReplyId/source wiring is exercised against the fake tx above. */
let uploadReturnsNull: boolean;
vi.mock("@/lib/documents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./../documents")>();
  return {
    ...actual,
    uploadDocumentBytes: vi.fn(async (bytes: Buffer, opts: { orgId: string; filename?: string }) => {
      if (uploadReturnsNull) return null;
      return {
        key: `documents/${opts.orgId}/2026/07/uuid-${opts.filename ?? "document"}`,
        // The route's sha256 is the STORED-bytes hash; mirror content-hash here.
        sha256: createHash("sha256").update(bytes).digest("hex"),
        sizeBytes: bytes.length,
      };
    }),
  };
});

import { parseAttachments, persistReplyAttachments } from "./inbound";

// ── parseAttachments: defensiveness ───────────────────────────────────────────

const PDF_B64 = Buffer.from("%PDF-1.4 fake pdf bytes").toString("base64");

function pdfAttachment(over: Record<string, unknown> = {}) {
  return { filename: "remit.pdf", content_type: "application/pdf", content: PDF_B64, ...over };
}

describe("parseAttachments — never throws, rejects non-usable input", () => {
  it("returns [] for the null / primitive / non-array family (never throws)", () => {
    for (const bad of [undefined, null, 0, 1, "str", true, false, {}, NaN, Symbol("x") as unknown]) {
      expect(parseAttachments(bad)).toEqual([]);
    }
  });

  it("skips array ITEMS that are null / primitives / arrays without throwing", () => {
    const raw = [null, 0, "x", true, [], pdfAttachment()];
    const out = parseAttachments(raw);
    expect(out).toHaveLength(1); // only the one valid PDF survives
    expect(out[0].contentType).toBe("application/pdf");
  });

  it("skips a metadata-only attachment (no inline base64 content)", () => {
    // The DOCUMENTED Resend inbound shape: id/filename/content_type but NO content.
    const raw = [{ id: "att_1", filename: "remit.pdf", content_type: "application/pdf", content_disposition: "inline" }];
    expect(parseAttachments(raw)).toEqual([]);
  });

  it("skips an attachment with a non-whitelisted mime (e.g. text/csv, octet-stream)", () => {
    expect(parseAttachments([pdfAttachment({ content_type: "text/csv" })])).toEqual([]);
    expect(parseAttachments([pdfAttachment({ content_type: "application/octet-stream" })])).toEqual([]);
    expect(parseAttachments([pdfAttachment({ content_type: "" })])).toEqual([]);
  });

  it("skips an oversized attachment (decoded > 10MB) without throwing", () => {
    // 11MB of base64-decoded bytes.
    const big = Buffer.alloc(11 * 1024 * 1024, 0x41).toString("base64");
    expect(parseAttachments([{ filename: "big.png", content_type: "image/png", content: big }])).toEqual([]);
  });

  it("skips an attachment whose base64 decodes to zero bytes", () => {
    expect(parseAttachments([pdfAttachment({ content: "" })])).toEqual([]);
    // Whitespace-only base64 decodes to an empty buffer → skipped, not stored.
    expect(parseAttachments([pdfAttachment({ content: "   " })])).toEqual([]);
  });

  it("accepts a whitelisted PDF/PNG/JPEG/WebP with inline content and decodes bytes", () => {
    for (const mime of ["application/pdf", "image/png", "image/jpeg", "image/webp"]) {
      const out = parseAttachments([pdfAttachment({ content_type: mime })]);
      expect(out).toHaveLength(1);
      expect(out[0].contentType).toBe(mime);
      expect(Buffer.isBuffer(out[0].bytes)).toBe(true);
      expect(out[0].bytes.length).toBeGreaterThan(0);
    }
  });

  it("reads the alternate `data` field and `name` fallback, and null filename when absent", () => {
    const viaData = parseAttachments([{ content_type: "image/png", data: PDF_B64, name: "scan.png" }]);
    expect(viaData).toHaveLength(1);
    expect(viaData[0].filename).toBe("scan.png");

    const noName = parseAttachments([{ content_type: "application/pdf", content: PDF_B64 }]);
    expect(noName[0].filename).toBeNull();
  });

  it("keeps the good attachments when mixed with bad ones (partial-success)", () => {
    const out = parseAttachments([
      pdfAttachment(),
      { content_type: "text/plain", content: PDF_B64 }, // wrong mime
      { filename: "meta-only.pdf", content_type: "application/pdf" }, // no content
      pdfAttachment({ filename: "second.pdf" }),
    ]);
    expect(out.map((a) => a.filename)).toEqual(["remit.pdf", "second.pdf"]);
  });
});

// ── persistReplyAttachments: dedupe on redelivery + best-effort ───────────────

describe("persistReplyAttachments — dedupe on redelivery + best-effort", () => {
  beforeEach(() => {
    documents = [];
    idSeq = 1;
    failNextDocCreate = null;
    uploadReturnsNull = false;
  });

  const bytes = Buffer.from("%PDF fake");
  const att = () => ({ filename: "remit.pdf", contentType: "application/pdf", bytes });

  it("creates one Document per usable attachment (source email, brokerReplyId set)", async () => {
    const created = await persistReplyAttachments("org1", "br_1", [att()]);
    expect(created).toBe(1);
    expect(documents).toHaveLength(1);
    expect(documents[0].source).toBe("email");
    expect(documents[0].brokerReplyId).toBe("br_1");
    expect(documents[0].loadId ?? null).toBeNull();
    expect(documents[0].uploadedById ?? null).toBeNull();
  });

  it("dedupes a REDELIVERY on (orgId, brokerReplyId, sha256) — no duplicate row", async () => {
    await persistReplyAttachments("org1", "br_1", [att()]);
    expect(documents).toHaveLength(1);
    // Same reply id + same bytes arrives again (Resend retried the webhook).
    const secondCreated = await persistReplyAttachments("org1", "br_1", [att()]);
    expect(secondCreated).toBe(0);
    expect(documents).toHaveLength(1); // still just one
  });

  it("does NOT dedupe the same bytes under a DIFFERENT reply (distinct evidence)", async () => {
    await persistReplyAttachments("org1", "br_1", [att()]);
    const created = await persistReplyAttachments("org1", "br_2", [att()]);
    expect(created).toBe(1);
    expect(documents).toHaveLength(2);
  });

  it("returns 0 and writes nothing when storage is off (upload returns null)", async () => {
    uploadReturnsNull = true;
    const created = await persistReplyAttachments("org1", "br_1", [att()]);
    expect(created).toBe(0);
    expect(documents).toHaveLength(0);
  });

  it("returns 0 for an empty attachment list (no work)", async () => {
    expect(await persistReplyAttachments("org1", "br_1", [])).toBe(0);
  });

  it("skips one failing row but persists the rest (never throws)", async () => {
    const a = { filename: "a.pdf", contentType: "application/pdf", bytes: Buffer.from("aaaa") };
    const b = { filename: "b.pdf", contentType: "application/pdf", bytes: Buffer.from("bbbb") };
    failNextDocCreate = new Error("transient DB fault");
    const created = await persistReplyAttachments("org1", "br_1", [a, b]);
    // First create throws (caught), second succeeds → 1 persisted, no throw.
    expect(created).toBe(1);
    expect(documents).toHaveLength(1);
    expect(documents[0].filename).toBe("b.pdf");
  });
});
