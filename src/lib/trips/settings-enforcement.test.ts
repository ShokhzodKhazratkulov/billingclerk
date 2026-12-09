import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const TRIP_MUTATION_ROUTES = [
  "src/app/api/trips/route.ts",
  "src/app/api/trips/builder/route.ts",
  "src/app/api/trips/[id]/assignment/route.ts",
  "src/app/api/trips/[id]/loads/route.ts",
  "src/app/api/trips/[id]/reorder/route.ts",
  "src/app/api/trips/[id]/ready/route.ts",
  "src/app/api/trips/[id]/release/route.ts",
  "src/app/api/trips/[id]/amend/route.ts",
  "src/app/api/trips/[id]/execute/route.ts",
  "src/app/api/trips/[id]/complete/route.ts",
  "src/app/api/trips/compensation-policies/route.ts",
  "src/app/api/trips/[id]/compensation/preview/route.ts",
] as const;

function text(path: string): string {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

describe("Trip feature enforcement census", () => {
  for (const route of TRIP_MUTATION_ROUTES) {
    it(`${route} enforces the feature in its transaction`, () => {
      expect(text(route)).toContain("requireTripWritesEnabledTx(tx, actor.orgId)");
    });
  }

  it("serializes governed cancellation without blocking rollback", () => {
    const route = text("src/app/api/trips/[id]/cancel/route.ts");
    expect(route).toContain("takeTripFeatureLock(tx, actor.orgId)");
    expect(route).not.toContain("requireTripWritesEnabledTx(tx, actor.orgId)");
  });

  it("gates pay reads and confirmation while leaving compensation void available for recovery", () => {
    const preview = text("src/app/api/trips/[id]/compensation/preview/route.ts");
    const compensation = text("src/app/api/trips/[id]/compensation/route.ts");
    expect(preview).toContain("requireTripDriverPayEnabled(settings)");
    expect(compensation).toContain("requireTripDriverPayEnabled(settings)");
    expect(compensation).toContain("takeTripFeatureLock(tx, actor.orgId)");
  });

  it("keeps the installed Trip pay rollout control reachable through the canonical settings mutation", () => {
    const component = text("src/components/settings/trip-operations-section.tsx");
    const paySwitch = component.match(
      /<Switch\s+aria-label="Trip-based driver pay"[\s\S]*?\/>/
    )?.[0];

    expect(paySwitch, "the Trip pay settings switch must remain present").toBeDefined();
    expect(paySwitch).toContain("disabled={disabled || !TRIP_DRIVER_PAY_AVAILABLE}");
    expect(paySwitch).toContain(
      "onCheckedChange={(driverPayEnabled) => update.mutate({ driverPayEnabled })}"
    );
    expect(paySwitch).not.toMatch(/\sdisabled\s*\/>/);
  });

  it("enforces fleet creation and pilot writes server-side", () => {
    expect(text("src/app/api/fleet/route.ts")).toContain(
      "requireFleetAssetWritesEnabledTx(tx, org.orgId)"
    );
    expect(text("src/app/api/trips/pilot/route.ts")).toContain(
      "requireTripWritesEnabledTx(tx, actor.orgId)"
    );
  });
});
