import { describe, it, expect } from "vitest";
import { readPdfPageCount, readPdfText } from "./read-pdf-text";
import { verificationRequiresReview, verifyParsedClaims, verifyParsedClaimsAlbum } from "./verify-parse";

/**
 * v1.2 readers + orchestrator. Proves:
 *  - a DIGITAL PDF's text layer is extracted and matched (grossConfirmed true)
 *  - a scanned PDF / image cannot be self-verified by the parsing model
 *  - the orchestrator routes by mime, is TOTAL (never throws), and stamps tri-state
 *  - the album path concatenates page texts before matching
 */

// A minimal DIGITAL PDF whose text layer reads:
//   "RATE CONFIRMATION total 1200.00 VIN 1HGCM82633A004352"
const DIGITAL_PDF_B64 =
  "JVBERi0xLjQKMSAwIG9iajw8L1R5cGUvQ2F0YWxvZy9QYWdlcyAyIDAgUj4+ZW5kb2JqCjIgMCBvYmo8PC9UeXBlL1BhZ2VzL0tpZHNbMyAwIFJdL0NvdW50IDE+PmVuZG9iagozIDAgb2JqPDwvVHlwZS9QYWdlL1BhcmVudCAyIDAgUi9NZWRpYUJveFswIDAgNjEyIDc5Ml0vQ29udGVudHMgNCAwIFIvUmVzb3VyY2VzPDwvRm9udDw8L0YxIDUgMCBSPj4+Pj4+ZW5kb2JqCjQgMCBvYmo8PC9MZW5ndGggOTA+PnN0cmVhbQpCVCAvRjEgMTIgVGYgNzIgNzIwIFRkIChSQVRFIENPTkZJUk1BVElPTiB0b3RhbCAxMjAwLjAwIFZJTiAxSEdDTTgyNjMzQTAwNDM1MikgVGogRVQKZW5kc3RyZWFtIGVuZG9iago1IDAgb2JqPDwvVHlwZS9Gb250L1N1YnR5cGUvVHlwZTEvQmFzZUZvbnQvSGVsdmV0aWNhPj5lbmRvYmoKeHJlZgowIDYKMDAwMDAwMDAwMCA2NTUzNSBmIAp0cmFpbGVyPDwvUm9vdCAxIDAgUi9TaXplIDY+PgpzdGFydHhyZWYKMAolJUVPRg==";
const DIGITAL_PDF = Buffer.from(DIGITAL_PDF_B64, "base64");
const GARBAGE = Buffer.from("not a real pdf, no text layer whatsoever, just bytes");

describe("readPdfText", () => {
  it("extracts a digital PDF's text layer", async () => {
    const text = await readPdfText(DIGITAL_PDF);
    expect(text).toContain("1200.00");
    expect(text).toContain("1HGCM82633A004352");
  });

  it("reads the PDF page count for OCR completeness checks", async () => {
    await expect(readPdfPageCount(DIGITAL_PDF)).resolves.toBe(1);
    await expect(readPdfPageCount(GARBAGE)).resolves.toBeNull();
  });

  it("a garbage / non-PDF buffer → null (never throws)", async () => {
    await expect(readPdfText(GARBAGE)).resolves.toBeNull();
  });

  it("an empty buffer → null", async () => {
    await expect(readPdfText(Buffer.alloc(0))).resolves.toBeNull();
  });
});

describe("verifyParsedClaims — orchestrator routing + tri-state", () => {
  it("text/plain: matches the utf8 text directly (paste path)", async () => {
    const bytes = Buffer.from(
      "RATE CON — Dallas to Phoenix — agreed rate $1,200.00 — VIN 1HGCM82633A004352 — net 30 quickpay",
      "utf-8"
    );
    const v = await verifyParsedClaims({ bytes, mime: "text/plain", claims: { grossCents: 120000, vin: "1HGCM82633A004352" } });
    expect(v.method).toBe("paste-text");
    expect(v.grossConfirmed).toBe(true);
    expect(v.vinConfirmed).toBe(true);
    expect(typeof v.checkedAt).toBe("string");
  });

  it("text/plain: an ABSENT claim → false (searched readable text)", async () => {
    const bytes = Buffer.from(
      "RATE CON — Dallas to Phoenix — agreed rate $500.00 — net 30 — plenty of readable characters here",
      "utf-8"
    );
    const v = await verifyParsedClaims({ bytes, mime: "text/plain", claims: { grossCents: 120000, vin: null } });
    expect(v.grossConfirmed).toBe(false); // $1,200 claimed, doc says $500
    expect(v.vinConfirmed).toBeNull(); // no VIN claim → unknown
  });

  it("application/pdf: digital PDF text layer confirms gross + VIN", async () => {
    const v = await verifyParsedClaims({
      bytes: DIGITAL_PDF,
      mime: "application/pdf",
      claims: { grossCents: 120000, vin: "1HGCM82633A004352" },
    });
    expect(v.method).toBe("pdf-text");
    expect(v.grossConfirmed).toBe(true);
    expect(v.vinConfirmed).toBe(true);
  });

  it("application/pdf: a scanned PDF remains explicitly AI-unverified", async () => {
    const v = await verifyParsedClaims({ bytes: GARBAGE, mime: "application/pdf", claims: { grossCents: 120000, vin: "1HGCM82633A004352" } });
    expect(v.method).toBe("image-ocr");
    expect(v.grossConfirmed).toBeNull();
    expect(v.vinConfirmed).toBeNull();
    expect(v.reviewRequired).toBe(true);
    expect(v.reviewReason).toBe("AI_SELF_CORROBORATION");
    expect(verificationRequiresReview(v)).toBe(true);
  });

  it("image/*: repeating the same model's wrong reading can never confirm gross or VIN", async () => {
    const v = await verifyParsedClaims({ bytes: GARBAGE, mime: "image/jpeg", claims: { grossCents: 120000, vin: "1HGCM82633A004352" } });
    expect(v.method).toBe("image-ocr");
    expect(v.grossConfirmed).toBeNull();
    expect(v.vinConfirmed).toBeNull();
    expect(v.reviewRequired).toBe(true);
    expect(verificationRequiresReview(v)).toBe(true);
  });

  it("unknown mime → all-null, method null (nothing to read)", async () => {
    const v = await verifyParsedClaims({ bytes: GARBAGE, mime: "application/zip", claims: { grossCents: 120000, vin: null } });
    expect(v.method).toBeNull();
    expect(v.grossConfirmed).toBeNull();
    expect(v.reviewRequired).toBe(false);
  });

  it("never throws on a totally empty input", async () => {
    const v = await verifyParsedClaims({ bytes: Buffer.alloc(0), mime: "", claims: { grossCents: null, vin: null } });
    expect(v.grossConfirmed).toBeNull();
    expect(v.vinConfirmed).toBeNull();
  });
});

describe("verifyParsedClaimsAlbum — multi-page concatenation", () => {
  it("concatenates page texts (rate on page 1, VIN on page 2) before matching", async () => {
    const page1 = Buffer.from("RATE CONFIRMATION — Dallas to Phoenix — agreed line-haul rate $1,200.00 total", "utf-8");
    const page2 = Buffer.from("VEHICLE — 2019 Honda — VIN 1HGCM82633A004352 — one unit on this load", "utf-8");
    const v = await verifyParsedClaimsAlbum({
      pages: [
        { bytes: page1, mime: "text/plain" },
        { bytes: page2, mime: "text/plain" },
      ],
      claims: { grossCents: 120000, vin: "1HGCM82633A004352" },
    });
    expect(v.grossConfirmed).toBe(true);
    expect(v.vinConfirmed).toBe(true);
    expect(v.reviewRequired).toBe(false);
  });

  it("an all-image album with the provider unavailable → all-null, never throws", async () => {
    const v = await verifyParsedClaimsAlbum({
      pages: [
        { bytes: GARBAGE, mime: "image/jpeg" },
        { bytes: GARBAGE, mime: "image/png" },
      ],
      claims: { grossCents: 120000, vin: "1HGCM82633A004352" },
    });
    expect(v.method).toBe("image-ocr");
    expect(v.grossConfirmed).toBeNull();
    expect(v.vinConfirmed).toBeNull();
    expect(v.reviewRequired).toBe(true);
  });

  it("an empty album → all-null", async () => {
    const v = await verifyParsedClaimsAlbum({ pages: [], claims: { grossCents: 120000, vin: null } });
    expect(v.grossConfirmed).toBeNull();
    expect(v.method).toBeNull();
  });
});
