import { beforeEach, describe, expect, it, vi } from "vitest";

const openRouterStructuredJson = vi.fn();
const readPdfPageCount = vi.fn();
vi.mock("@/lib/ai/openrouter-core", () => ({
  OPENROUTER_DOCUMENT_MODEL: "google/gemini-3-flash-preview",
  openRouterStructuredJson: (...args: unknown[]) => openRouterStructuredJson(...args),
}));
vi.mock("@/lib/verification/read-pdf-text", () => ({
  readPdfPageCount: (...args: unknown[]) => readPdfPageCount(...args),
}));

import { MAX_RECON_ATTACHMENT_BYTES } from "./document-media";
import {
  OCR_MODEL_DEFAULT,
  ocrAttachmentToText,
  parseOcrBody,
  readAttachmentDocument,
} from "./ocr-extract";

const PDF = Buffer.from("fake-pdf");

beforeEach(() => {
  vi.clearAllMocks();
  readPdfPageCount.mockResolvedValue(1);
  openRouterStructuredJson.mockResolvedValue({
    ok: true,
    data: {
      legible: true,
      documentType: "payment remittance",
      pages: [{ index: 0, text: "Order 575112 $1,200.00" }],
    },
    provenance: {
      provider: "openrouter",
      model: "google/gemini-3-flash-preview",
      requestId: "req-1",
      promptTokens: 10,
      completionTokens: 10,
    },
  });
});

describe("parseOcrBody", () => {
  it("orders and joins legible pages without rewriting source text", () => {
    expect(parseOcrBody({
      legible: true,
      pages: [
        { index: 1, text: "line B" },
        { index: 0, text: "line A" },
      ],
    }, 2)).toEqual({ text: "line A\nline B", incomplete: false });
  });

  it("rejects blank/illegible/malformed provider objects", () => {
    expect(parseOcrBody(null)).toBeNull();
    expect(parseOcrBody({ legible: false, pages: [{ index: 0, text: "invented" }] })).toBeNull();
    expect(parseOcrBody({ legible: true, pages: "bad" })).toBeNull();
    expect(parseOcrBody({ legible: true, pages: [{ index: "0", text: "x" }] })).toBeNull();
    expect(parseOcrBody({ legible: true, pages: [{ index: 0, text: "  " }] })).toBeNull();
  });

  it("bounds joined output at 200,000 characters", () => {
    const huge = "a".repeat(150_000);
    const result = parseOcrBody({
      legible: true,
      pages: [{ index: 0, text: huge }, { index: 1, text: huge }],
    }, 2);
    expect(result?.text).toHaveLength(200_000);
    expect(result?.text[150_000]).toBe("\n");
    expect(result?.incomplete).toBe(true);
  });

  it("marks missing page indices and an unknown PDF page count incomplete", () => {
    expect(parseOcrBody({
      legible: true,
      pages: [{ index: 0, text: "line A" }, { index: 2, text: "line C" }],
    }, 3)).toEqual({
      text: "line A\nline C",
      incomplete: true,
    });
    expect(parseOcrBody({
      legible: true,
      pages: [{ index: 0, text: "line A" }],
    }, null)).toEqual({ text: "line A", incomplete: true });
    expect(parseOcrBody({
      legible: true,
      pages: [{ index: 0, text: "line A" }, { index: 0, text: "line B" }],
    }, 1)).toBeNull();
  });
});

describe("ocrAttachmentToText", () => {
  it("uses the one pinned OpenRouter/Gemini model and native PDF document input", async () => {
    expect(OCR_MODEL_DEFAULT).toBe("google/gemini-3-flash-preview");
    await expect(ocrAttachmentToText(PDF, "application/pdf")).resolves.toBe("Order 575112 $1,200.00");
    expect(openRouterStructuredJson).toHaveBeenCalledTimes(1);
    const args = openRouterStructuredJson.mock.calls[0][0];
    expect(args).toMatchObject({
      schemaName: "haulspan_document_transcription",
      parts: [{
        base64: PDF.toString("base64"),
        mimeType: "application/pdf",
        filename: "document.pdf",
      }],
      maxInputBytes: MAX_RECON_ATTACHMENT_BYTES,
    });
    expect(args.schema).toMatchObject({
      type: "object",
      additionalProperties: false,
      required: ["legible", "documentType", "pages"],
    });
  });

  it("returns the complete provider receipt for production evidence provenance", async () => {
    await expect(readAttachmentDocument(PDF, "application/pdf")).resolves.toEqual({
      text: "Order 575112 $1,200.00",
      provenance: {
        provider: "openrouter",
        model: "google/gemini-3-flash-preview",
        requestId: "req-1",
        promptTokens: 10,
        completionTokens: 10,
      },
      incomplete: false,
    });
  });

  it("refuses empty, unsupported, and oversize attachments before provider work", async () => {
    await expect(ocrAttachmentToText(Buffer.alloc(0), "image/png")).resolves.toBeNull();
    await expect(ocrAttachmentToText(Buffer.from("x"), "text/csv")).resolves.toBeNull();
    await expect(
      ocrAttachmentToText(Buffer.alloc(MAX_RECON_ATTACHMENT_BYTES + 1), "application/pdf")
    ).resolves.toBeNull();
    expect(openRouterStructuredJson).not.toHaveBeenCalled();
  });

  it.each(["unconfigured", "timeout", "provider_error", "invalid_response"])(
    "fails soft on %s",
    async (reason) => {
      openRouterStructuredJson.mockResolvedValueOnce({ ok: false, reason });
      await expect(ocrAttachmentToText(PDF, "application/pdf")).resolves.toBeNull();
    }
  );

  it("fails soft when a successful provider envelope violates the domain shape", async () => {
    openRouterStructuredJson.mockResolvedValueOnce({
      ok: true,
      data: { legible: true, pages: [{ index: 0, text: 42 }] },
      provenance: {},
    });
    await expect(ocrAttachmentToText(PDF, "application/pdf")).resolves.toBeNull();
  });
});
