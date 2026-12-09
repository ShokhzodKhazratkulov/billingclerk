import { readFileSync, readdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

function text(path: string): string {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

function sourceFiles(path: string): string[] {
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const child = join(path, entry.name);
    if (entry.isDirectory()) return sourceFiles(child);
    return [".ts", ".tsx"].includes(extname(entry.name)) &&
      !entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".test.tsx")
      ? [child]
      : [];
  });
}

describe("Trip route authority client invalidation", () => {
  it("refreshes Trip fingerprints after load and split allocation writes", () => {
    const loads = text("src/lib/hooks/use-loads.ts");
    const orders = text("src/lib/hooks/use-order-vehicles.ts");

    expect(loads).toContain('requestJson<Load>("/api/loads"');
    expect(loads).toContain("await invalidateTripCaches(qc)");
    expect(orders).toContain("/split`");
    expect(orders.match(/await invalidateTripCaches\(queryClient\)/g)).toHaveLength(2);
  });

  it("refreshes Trip fingerprints after the exposed driver-pay setting write", () => {
    const settings = text("src/lib/hooks/use-trip-settings.ts");

    expect(settings).toContain('requestJson<TripSettings>("/api/settings/trips"');
    expect(settings).toContain("await invalidateTripCaches(queryClient)");
  });

  it("requires any future in-app compensation-policy writer to invalidate Trip authority", () => {
    const callers = [
      ...sourceFiles(resolve(process.cwd(), "src/components")),
      ...sourceFiles(resolve(process.cwd(), "src/lib/hooks")),
    ].filter((file) =>
      readFileSync(file, "utf8").includes("/api/trips/compensation-policies")
    );

    for (const file of callers) {
      expect(readFileSync(file, "utf8"), file).toContain("invalidateTripCaches");
    }
  });
});
