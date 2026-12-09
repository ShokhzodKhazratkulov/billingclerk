import { describe, expect, it } from "vitest";
import { factorStampValidationError } from "@/lib/factoring/stamp";

function png(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(24);
  Buffer.from("89504e470d0a1a0a", "hex").copy(bytes, 0);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

function jpeg(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(13);
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x08, 0x08]);
  bytes.writeUInt16BE(height, 7);
  bytes.writeUInt16BE(width, 9);
  bytes.set([0x03, 0x01], 11);
  return bytes;
}

describe("factor NOA stamp byte validation", () => {
  it("accepts bounded PNG and JPEG dimensions", () => {
    expect(factorStampValidationError(png(600, 240), "image/png")).toBeNull();
    expect(factorStampValidationError(jpeg(600, 240), "image/jpeg")).toBeNull();
  });

  it("refuses MIME spoofing, malformed images, and decoded-size bombs", () => {
    expect(factorStampValidationError(Buffer.from("not an image"), "image/png")).toMatch(/do not match/);
    expect(factorStampValidationError(png(4096, 4096), "image/png")).toMatch(/too large/);
    expect(factorStampValidationError(jpeg(0, 10), "image/jpeg")).toMatch(/too large/);
  });
});
