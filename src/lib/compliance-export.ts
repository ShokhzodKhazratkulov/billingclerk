import { PassThrough, type Readable } from "node:stream";
import JSZip from "jszip";
import { formatDateUTC } from "@/lib/date-utils";
import { csvEscape } from "@/lib/table-export";

/** One current compliance version, the entries this package is built from —
 *  the spine's replacement for the legacy DriverDocument row shape (F-2;
 *  client stopped selecting the table in release 1, PR #435; dropped in
 *  release 2, migration 20260829160000). */
export interface DotPackageDocument {
  id: string;
  category: string;
  docClass: string;
  filename: string | null;
  fileKey: string | null;
  expiresOn: Date | null;
  issuedOn: Date | null;
  notes: string | null;
  createdAt: Date;
}

export interface DotPackageDriver {
  id: string;
  name: string;
  documents: DotPackageDocument[];
}

export interface DotPackageEntry {
  document: DotPackageDocument;
  packageFilename: string | null;
}

/** Safe for ZIP entry segments and Content-Disposition filenames. */
export function sanitizeArchiveName(value: string, fallback: string): string {
  const safe = value
    .normalize("NFKC")
    .replace(/[\\/]/g, "_")
    .replace(/\.\./g, "_")
    .replace(/[\u0000-\u001f\u007f]/g, "_")
    .replace(/[^a-zA-Z0-9._ -]/g, "_")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 100);
  return safe || fallback;
}

function suffixFilename(filename: string, suffix: string): string {
  const dot = filename.lastIndexOf(".");
  if (dot <= 0) return `${filename}-${suffix}`;
  return `${filename.slice(0, dot)}-${suffix}${filename.slice(dot)}`;
}

/** Plan every file name first so collisions cannot silently overwrite entries. */
export function planDotPackageEntries(documents: DotPackageDocument[]): DotPackageEntry[] {
  const used = new Set<string>();
  return documents.map((document) => {
    if (!document.fileKey) return { document, packageFilename: null };

    const type = sanitizeArchiveName(document.category, "Document");
    const original = sanitizeArchiveName(
      document.filename ?? `document-${document.id}`,
      `document-${document.id}`
    );
    let candidate = `${type}-${original}`.slice(0, 180);
    if (used.has(candidate.toLowerCase())) {
      candidate = suffixFilename(candidate, sanitizeArchiveName(document.id.slice(-8), "copy"));
    }
    let counter = 2;
    while (used.has(candidate.toLowerCase())) {
      candidate = suffixFilename(candidate, String(counter));
      counter += 1;
    }
    used.add(candidate.toLowerCase());
    return { document, packageFilename: candidate };
  });
}

function csvLine(values: string[]): string {
  return values.map(csvEscape).join(",");
}

export function dotManifestCsv(entries: DotPackageEntry[]): string {
  return [
    csvLine([
      "Document ID",
      "Category",
      "Class",
      "Original filename",
      "Package filename",
      "Expiration date",
      "File included",
      "Notes",
      "Created",
    ]),
    ...entries.map(({ document, packageFilename }) =>
      csvLine([
        document.id,
        document.category,
        document.docClass,
        document.filename ?? "",
        packageFilename ?? "",
        document.expiresOn ? formatDateUTC(document.expiresOn) : "",
        packageFilename ? "Yes" : "No",
        document.notes ?? "",
        formatDateUTC(document.createdAt),
      ])
    ),
  ].join("\n");
}

export function dotPackageDownloadName(driver: Pick<DotPackageDriver, "id" | "name">): string {
  const name = sanitizeArchiveName(driver.name, "driver").replace(/\s+/g, "-");
  const id = sanitizeArchiveName(driver.id, "unknown");
  return `dot-audit-${name}-${id}.zip`;
}

/** Build a streaming ZIP. The route owns source acquisition and error telemetry. */
export function createDotPackage(
  driver: DotPackageDriver,
  streams: ReadonlyMap<string, Readable>
): PassThrough {
  const entries = planDotPackageEntries(driver.documents);
  const zip = new JSZip();
  zip.file("manifest.csv", dotManifestCsv(entries));

  for (const entry of entries) {
    if (!entry.packageFilename) continue;
    const stream = streams.get(entry.document.id);
    if (!stream) throw new Error(`Missing source stream for document ${entry.document.id}`);
    zip.file(`documents/${entry.packageFilename}`, stream);
  }

  // JSZip returns its readable-stream implementation. Pipe through a native
  // PassThrough so Next can convert it to a standards Web ReadableStream.
  const generated = zip.generateNodeStream({ type: "nodebuffer", streamFiles: true });
  const output = new PassThrough();
  generated.once("error", (error) => output.destroy(error));
  generated.pipe(output);
  return output;
}
