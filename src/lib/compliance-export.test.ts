import { Readable } from "node:stream";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import {
  createDotPackage,
  dotManifestCsv,
  dotPackageDownloadName,
  planDotPackageEntries,
  sanitizeArchiveName,
  type DotPackageDocument,
} from "./compliance-export";

function document(
  id: string,
  overrides: Partial<DotPackageDocument> = {}
): DotPackageDocument {
  return {
    id,
    category: "CDL",
    docClass: "Document",
    filename: `${id}.pdf`,
    fileKey: `documents/compliance-docs/org_1/${id}.pdf`,
    expiresOn: new Date("2026-08-01T00:00:00.000Z"),
    issuedOn: new Date("2026-01-01T00:00:00.000Z"),
    notes: null,
    createdAt: new Date("2026-07-01T00:00:00.000Z"),
    ...overrides,
  };
}

async function streamBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

describe("DOT compliance package", () => {
  it("creates a readable ZIP with file bytes and a manifest entry for metadata-only rows", async () => {
    const file = document("doc_file", {
      filename: "license, front.pdf",
      notes: '=HYPERLINK("https://evil")',
    });
    const metadata = document("doc_meta", {
      category: "Insurance",
      filename: null,
      fileKey: null,
      expiresOn: null,
      notes: "metadata only",
    });
    const archive = createDotPackage(
      { id: "drv_1", name: "Alex Driver", documents: [file, metadata] },
      new Map([[file.id, Readable.from(Buffer.from("license-bytes"))]])
    );

    const zip = await JSZip.loadAsync(await streamBuffer(archive));
    const manifest = await zip.file("manifest.csv")?.async("string");
    expect(manifest).toContain('"license, front.pdf"');
    expect(manifest).toContain("'=HYPERLINK");
    expect(manifest).toContain("doc_meta,Insurance,Document,,,,No,metadata only");

    const packaged = Object.keys(zip.files).find((name) => name.startsWith("documents/CDL-"));
    expect(packaged).toBeDefined();
    await expect(zip.file(packaged ?? "")?.async("string")).resolves.toBe("license-bytes");
    expect(Object.keys(zip.files).filter((name) => !zip.files[name].dir)).toHaveLength(2);
  });

  it("sanitizes traversal and control characters and resolves case-insensitive collisions", () => {
    const entries = planDotPackageEntries([
      document("doc_one", { filename: "../CDL/scan.pdf" }),
      document("doc_two", { filename: "../cdl/SCAN.pdf" }),
    ]);
    const names = entries.map((entry) => entry.packageFilename ?? "");
    expect(names[0]).not.toMatch(/[\\/]|\.\./);
    expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(2);
    expect(sanitizeArchiveName("\r\n../", "fallback")).not.toMatch(/[\\/\r\n]|\.\./);
    expect(sanitizeArchiveName("", "fallback")).toBe("fallback");
  });

  it("creates a valid manifest-only ZIP for a driver with zero documents", async () => {
    const archive = createDotPackage(
      { id: "drv_1", name: "No Docs", documents: [] },
      new Map()
    );
    const zip = await JSZip.loadAsync(await streamBuffer(archive));
    const manifest = await zip.file("manifest.csv")?.async("string");
    expect(manifest?.split("\n")).toHaveLength(1);
    expect(Object.keys(zip.files)).toEqual(["manifest.csv"]);
  });

  it("keeps download names header-safe", () => {
    expect(dotPackageDownloadName({ id: "drv/1", name: 'A\r\n"Driver' })).toBe(
      "dot-audit-A___Driver-drv_1.zip"
    );
  });

  it("throws rather than silently omitting a missing file stream", () => {
    expect(() =>
      createDotPackage(
        { id: "drv_1", name: "Alex", documents: [document("doc_1")] },
        new Map()
      )
    ).toThrow(/Missing source stream/);
  });

  it("escapes every manifest field", () => {
    const csv = dotManifestCsv(planDotPackageEntries([
      document("=id", { category: "+type", filename: "@file", notes: "line\none" }),
    ]));
    expect(csv).toContain("'=id");
    expect(csv).toContain("'+type");
    expect(csv).toContain("'@file");
    expect(csv).toContain('"line\none"');
  });
});
