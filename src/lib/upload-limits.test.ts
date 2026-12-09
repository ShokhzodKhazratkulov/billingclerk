import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DOCUMENT_UPLOAD_ALLOWED_TYPES, DOCUMENT_UPLOAD_MAX_BYTES } from "./upload-limits";

/**
 * Panel L2-F6: until the compliance upload route adopts upload-limits.ts
 * (deferred past Wave B to avoid a merge seam), its private ALLOWED_TYPES /
 * MAX_BYTES literals must equal the shared module — two upload surfaces,
 * one contract. Parses the route SOURCE; falsified by adding a MIME type to
 * either side alone → red.
 */
const ROUTE = join(process.cwd(), "src/app/api/compliance/documents/upload/route.ts");

describe("upload-limits ↔ compliance upload route literals", () => {
  const source = readFileSync(ROUTE, "utf8");

  it("ALLOWED_TYPES equals DOCUMENT_UPLOAD_ALLOWED_TYPES", () => {
    const block = /const ALLOWED_TYPES = \[([\s\S]*?)\];/.exec(source);
    expect(block).not.toBeNull();
    const types = [...block![1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(types).toEqual([...DOCUMENT_UPLOAD_ALLOWED_TYPES]);
  });

  it("MAX_BYTES equals DOCUMENT_UPLOAD_MAX_BYTES", () => {
    const m = /const MAX_BYTES = ([0-9 *]+);/.exec(source);
    expect(m).not.toBeNull();
    expect(Function(`return (${m![1]});`)()).toBe(DOCUMENT_UPLOAD_MAX_BYTES);
  });
});
