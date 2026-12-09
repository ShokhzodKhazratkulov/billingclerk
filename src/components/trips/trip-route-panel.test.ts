import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  new URL("./trip-route-panel.tsx", import.meta.url),
  "utf8"
);

describe("Trip route point selection contract", () => {
  it("keeps one local selection owner while syncing builder stop changes", () => {
    expect(source).toContain("const selectedPointId = localSelection;");
    expect(source).toMatch(
      /React\.useEffect\(\(\) => \{\s*setLocalSelection\(selectedStopId \?\? null\);\s*\}, \[selectedStopId\]\);/
    );
    expect(source).toContain("setLocalSelection(pointId);");
    expect(source).not.toContain("selectedStopId ?? localSelection");
  });

  it("keeps route labels readable and every product action touch-safe", () => {
    expect(source).not.toMatch(/text-\[(?:9|10|11)px\]/);
    expect(source).not.toContain('size="sm"');
  });

  it("uses the shared Trip planning role policy for route actions", () => {
    expect(source).toContain('import { canPlanTrips } from "@/lib/trips/permissions";');
    expect(source).toContain("const canManage = canPlanTrips(meQuery.data?.role);");
    expect(source).toContain('const canPlan = trip.status === "Planning" && canManage;');
    expect(source).toContain("canManage={canManage}");
    expect(source).not.toContain('meQuery.data?.role === "admin"');
  });

  it("retains cached route truth and exposes selection and unknown-capacity semantics", () => {
    expect(source).toContain("routeQuery.error && !plan");
    expect(source).toContain("The last complete route and economics remain visible.");
    expect(source).toContain('aria-pressed={selectedPointId === leg.to.id}');
    expect(source).toContain('import { TripCapacityDecision } from "./trip-capacity-decision";');
    expect(source).toContain("<TripCapacityDecision plan={displayedPlan} />");
    expect(source).toContain("<TripCapacityDecision capacity={trip.capacity} stops={trip.stops} />");
    expect(source).toContain('<MapboxServiceDisclosure service="Directions" />');
  });
});
