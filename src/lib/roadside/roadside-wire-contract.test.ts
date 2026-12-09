import { describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const { captureError } = vi.hoisted(() => ({ captureError: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/observe", () => ({ captureError }));

import { roadsideInspectionWire } from "./route-support";

const ROOT = process.cwd();

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory()
      ? routeFiles(path)
      : name === "route.ts"
        ? [path]
        : [];
  });
}

describe("roadside response storage-capability boundary (C-6)", () => {
  it("never serializes a raw key and renders an out-of-namespace pointer absent", () => {
    const foreignKey =
      "documents/roadside-reports/org-b/2026/08/private-report.pdf";
    const wire = roadsideInspectionWire(
      {
        id: "inspection-a",
        reportFileKey: foreignKey,
        reportFilename: "private-report.pdf",
      },
      "org-a"
    );

    expect(wire).toEqual({
      id: "inspection-a",
      reportFilename: null,
      hasReport: false,
    });
    expect(wire).not.toHaveProperty("reportFileKey");
    expect(JSON.stringify(wire)).not.toContain(foreignKey);
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        scope: "roadside.response.report_pointer.invalid",
        extra: { orgId: "org-a", inspectionId: "inspection-a" },
      })
    );
  });

  it("exposes only hasReport for a valid tenant-owned pointer", () => {
    const ownKey =
      "documents/roadside-reports/org-a/2026/08/report.pdf";
    const wire = roadsideInspectionWire(
      {
        id: "inspection-a",
        reportFileKey: ownKey,
        reportFilename: "report.pdf",
      },
      "org-a"
    );

    expect(wire).toEqual({
      id: "inspection-a",
      reportFilename: "report.pdf",
      hasReport: true,
    });
    expect(wire).not.toHaveProperty("reportFileKey");
    expect(JSON.stringify(wire)).not.toContain(ownKey);
  });

  it("wraps every list, detail, and mutation inspection response", () => {
    const files = routeFiles(resolve(ROOT, "src/app/api/safety/roadside"));
    // 7 inspection/violation routes + the Wave D KPI summary route, which
    // returns counts only and never serializes an inspection row (the
    // offender scan below still runs over it).
    expect(files).toHaveLength(8);
    const sources = files.map((file) => ({ file, source: readFileSync(file, "utf8") }));

    const offenders = sources.flatMap(({ file, source }) => {
      const reasons: string[] = [];
      if (/inspection:\s*(?:result|write)\.inspection\b/.test(source)) {
        reasons.push("serializes a writer row directly");
      }
      if (/NextResponse\.json\(page\)/.test(source)) {
        reasons.push("serializes the list page directly");
      }
      return reasons.map((reason) => `${file}: ${reason}`);
    });
    expect(offenders).toEqual([]);

    const wireCalls = sources.reduce(
      (count, { source }) =>
        count + (source.match(/roadsideInspectionWire\(/g)?.length ?? 0),
      0
    );
    expect(wireCalls).toBe(10);

    const hook = readFileSync(
      resolve(ROOT, "src/lib/hooks/use-roadside.ts"),
      "utf8"
    );
    const drawer = readFileSync(
      resolve(ROOT, "src/components/safety/roadside-inspection-drawer.tsx"),
      "utf8"
    );
    expect(hook).not.toContain("reportFileKey");
    expect(drawer).not.toContain("reportFileKey");
    expect(hook).toContain("hasReport: boolean");
    expect(drawer).toContain("inspection.hasReport");
  });
});
