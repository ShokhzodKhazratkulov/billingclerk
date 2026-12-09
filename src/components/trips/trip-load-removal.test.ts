import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function text(path: string): string {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

const drawer = text("src/components/trips/trip-detail-drawer.tsx");
const mutations = text("src/lib/hooks/use-trip-mutations.ts");
const membership = text("src/lib/trips/membership.ts");
const route = text("src/app/api/trips/[id]/loads/route.ts");

/**
 * HS-6: `DELETE /api/trips/[id]/loads` worked, but nothing in the UI could
 * reach it — a dispatcher who added the wrong load had no way to take it off a
 * Planning Trip.
 */
describe("Remove a load from a Planning Trip", () => {
  it("keeps the server as the real gate the drawer only mirrors (C-2)", () => {
    expect(route).toContain('requireRole(["admin", "dispatcher"])');
    expect(route).toContain("removeLoadFromTrip(tx, actor, id, input)");
    // readPlanningTrip is what actually refuses a non-Planning Trip.
    expect(membership).toMatch(
      /export async function removeLoadFromTrip[\s\S]*?readPlanningTrip\(tx, actor\.orgId, tripId, input\.expectedVersion\)/
    );
    expect(drawer).toContain('trip.status === "Planning" && canPlanTrips(role)');
  });

  it("sends the versioned, idempotent DELETE envelope the route parses", () => {
    expect(mutations).toContain("export function useRemoveTripLoad(tripId: string)");
    expect(mutations).toMatch(
      /useRemoveTripLoad[\s\S]*?`\/api\/trips\/\$\{encodeURIComponent\(tripId\)\}\/loads`[\s\S]*?method: "DELETE"/
    );
    expect(drawer).toContain("requestId: requestId(),");
    expect(drawer).toContain("expectedVersion: trip.version,");
    expect(drawer).toContain("loadId: pending.id,");
  });

  it("routes the write through the sanctioned cache fan-out (C-4)", () => {
    expect(mutations).toMatch(
      /useRemoveTripLoad[\s\S]*?await invalidateTripCaches\(queryClient\)/
    );
    expect(mutations).toMatch(
      /useRemoveTripLoad[\s\S]*?scope: \{ id: `trip-\$\{tripId\}-writes` \}/
    );
  });

  it("names the load and the consequence before removing it", () => {
    expect(drawer).toContain("Remove {pendingLabel} from this Trip?");
    expect(drawer).toContain(
      "Stops for this load will be cancelled; the load returns to Unplanned."
    );
    expect(drawer).toContain("Keep on Trip");
    expect(drawer).toContain("Remove load");
  });
});
