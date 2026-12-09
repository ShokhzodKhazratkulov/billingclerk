import { describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { stripTsComments } from "../../../tests/helpers/strip-ts-comments";

vi.mock("server-only", () => ({}));

import { isRoadsideReportKey, mintRoadsideReportKeyPrefix } from "./report-file";

/**
 * C-6 / C-17 (ARCH-SPEC-tree2 §8.11): the `roadside-reports` namespace
 * segment is spelled ONCE, in report-file.ts; the upload and download routes
 * import it. A download route spelling its own prefix would drift from the
 * upload's and either 404 every legitimate file or serve a foreign one.
 *
 * Falsified by spelling the literal `roadside-reports` inside the download
 * route's own namespace check → two product files carry it → red (F9: a
 * singular `roadside-report/` is a different string, so the count stays 1).
 */
const REPO_ROOT = join(__dirname, "..", "..", "..");

const stripComments = stripTsComments;

function productFilesCarrying(literal: string): string[] {
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".next") continue;
        walk(full);
        continue;
      }
      if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
      if (stripComments(readFileSync(full, "utf8")).includes(literal)) {
        hits.push(relative(REPO_ROOT, full).replace(/\\/g, "/"));
      }
    }
  };
  walk(join(REPO_ROOT, "src"));
  return hits;
}

describe("roadside report namespace (C-6 / C-17)", () => {
  it("isRoadsideReportKey accepts only this org's roadside-reports namespace", () => {
    expect(isRoadsideReportKey("documents/roadside-reports/orgA/2026/08/x.pdf", "orgA")).toBe(true);
    expect(isRoadsideReportKey("documents/roadside-reports/orgA/2026/08/x.pdf", "orgAB")).toBe(false);
    expect(isRoadsideReportKey("documents/roadside-reports/orgAB/2026/08/x.pdf", "orgA")).toBe(false);
    expect(isRoadsideReportKey("documents/roadside-reports/orgA/../orgB/x.pdf", "orgA")).toBe(false);
    expect(isRoadsideReportKey("documents/compliance-docs/orgA/x.pdf", "orgA")).toBe(false);
    expect(isRoadsideReportKey(null, "orgA")).toBe(false);
    expect(isRoadsideReportKey("", "orgA")).toBe(false);
  });

  it("mintRoadsideReportKeyPrefix is putDocument's datePrefix (documents/ is prefixed by putDocument)", () => {
    expect(mintRoadsideReportKeyPrefix("orgA", new Date("2026-08-30T00:00:00Z"))).toBe("roadside-reports/orgA/2026/08");
    expect(mintRoadsideReportKeyPrefix("orgA", new Date("2026-12-01T23:59:59Z"))).toBe("roadside-reports/orgA/2026/12");
    // The minted key round-trips through the namespace check.
    const key = `documents/${mintRoadsideReportKeyPrefix("orgA", new Date())}/abc-report.pdf`;
    expect(isRoadsideReportKey(key, "orgA")).toBe(true);
  });

  it("the literal `roadside-reports` appears in exactly ONE product file — src/lib/roadside/report-file.ts", () => {
    expect(productFilesCarrying("roadside-reports")).toEqual(["src/lib/roadside/report-file.ts"]);
  });
});
