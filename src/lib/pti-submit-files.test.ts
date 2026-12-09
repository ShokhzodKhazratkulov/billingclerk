import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { PTI_TEST_JPEG, PTI_TEST_PNG, PTI_TEST_WEBP } from "@/lib/pti-image.fixture";
import { PTI_SUBMIT_MAX_BYTES, PTI_SUBMIT_PHOTO_MAX_BYTES } from "@/lib/pti-evidence-limits";
import { isDecodablePtiImage, readPtiSubmitForm, readPtiSubmitPhotos } from "@/lib/pti-submit-files";

const manifest = [{ sectionKey: "engine", itemKey: "oil", clientMutationId: "photo-id-1234", fileField: "photo_0" }];
const jpeg = new File([PTI_TEST_JPEG], "leak.jpg", { type: "image/jpeg" });

describe("PTI multipart file safety", () => {
  it("reads actual bytes attached under the exact manifest field", async () => {
    const form = new FormData();
    form.set("photo_0", jpeg);
    const result = await readPtiSubmitPhotos(form, manifest);
    expect(result).toMatchObject({ ok: true, photos: [{ ...manifest[0], bytes: PTI_TEST_JPEG, contentType: "image/jpeg", filename: "pti-evidence.jpg" }] });
  });
  it("decodes all supported raster formats and refuses header-only or truncated evidence", async () => {
    for (const [bytes, mime] of [[PTI_TEST_PNG, "image/png"], [PTI_TEST_JPEG, "image/jpeg"], [PTI_TEST_WEBP, "image/webp"]] as const) {
      expect(await isDecodablePtiImage(bytes, mime)).toBe(true);
      expect(await isDecodablePtiImage(bytes.subarray(0, 12), mime)).toBe(false);
    }
  });
  it("refuses a decodable image above the 40-megapixel decompression bound", async () => {
    const bytes = await sharp({ create: { width: 7000, height: 6000, channels: 3, background: "white" } }).png().toBuffer();
    expect(await isDecodablePtiImage(bytes, "image/png")).toBe(false);
  });
  it("refuses missing, duplicate, empty, unlisted, oversized and MIME-forged photo parts", async () => {
    const cases = [
      new FormData(),
      new FormData(),
      new FormData(),
      new FormData(),
      new FormData(),
      new FormData(),
    ];
    cases[1].append("photo_0", jpeg); cases[1].append("photo_0", jpeg);
    cases[2].set("photo_0", new File([], "empty.jpg", { type: "image/jpeg" }));
    cases[3].set("photo_0", jpeg); cases[3].set("unlisted", jpeg);
    cases[4].set("photo_0", new File([new Uint8Array(PTI_SUBMIT_PHOTO_MAX_BYTES + 1)], "large.jpg", { type: "image/jpeg" }));
    cases[5].set("photo_0", new File(["<svg onload='bad()'/>"] , "forged.jpg", { type: "image/jpeg" }));
    for (const form of cases) expect(await readPtiSubmitPhotos(form, manifest)).toMatchObject({ ok: false });
  });
  it("rejects a declared oversized request without reading the body", async () => {
    const request = new Request("https://example.com", { method: "POST", headers: { "content-length": String(PTI_SUBMIT_MAX_BYTES + 1) }, body: "small" });
    await expect(readPtiSubmitForm(request)).rejects.toMatchObject({ reason: "request_too_large" });
    expect(request.bodyUsed).toBe(false);
  });
  it("bounds the real stream without Content-Length and cancels after exceeding 4MB", async () => {
    let chunksRead = 0;
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { chunksRead++; controller.enqueue(new Uint8Array(1024 * 1024)); },
      cancel,
    });
    const options: RequestInit & { duplex: "half" } = { method: "POST", body: stream, duplex: "half" };
    await expect(readPtiSubmitForm(new Request("https://example.com", options))).rejects.toMatchObject({ reason: "request_too_large" });
    expect(cancel).toHaveBeenCalledOnce();
    expect(chunksRead).toBeLessThanOrEqual(5);
  });
  it("keeps the initial body budget below the measured platform limit without changing late-photo compatibility", () => {
    expect(PTI_SUBMIT_MAX_BYTES).toBe(4_000_000);
    expect(PTI_SUBMIT_PHOTO_MAX_BYTES).toBe(10 * 1024 * 1024);
  });
  it("returns a named invalid_input for malformed multipart", async () => {
    await expect(readPtiSubmitForm(new Request("https://example.com", { method: "POST", body: "broken", headers: { "content-type": "multipart/form-data; boundary=pti" } }))).rejects.toMatchObject({ reason: "invalid_input" });
  });
});
