import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));

vi.mock("@tanstack/react-query", () => ({
  useMutation: vi.fn((options: unknown) => options),
  useQuery: vi.fn(),
  useQueryClient: vi.fn(() => ({ invalidateQueries: query.invalidateQueries })),
}));

import { fleetKey } from "./use-fleet";
import { driversKey } from "./use-loads";
import { complianceExpiringKeyRoot } from "./use-compliance";
import { fleetUnitKey, fleetUnitsKeyRoot, useSetFleetUnitArchived, useUpdateFleetUnit } from "./use-fleet-units";

interface CapturedMutation { onSuccess?: (data?: unknown, vars?: unknown) => void }

/**
 * C-4 cache coherence for the /fleet workspace (FLT-9): an edit invalidates,
 * IN ORDER, the open unit, every fleet-units variant (list + summary +
 * inspections), the dispatch selector (`fleetKey` — unit number and status
 * show there) and the drivers list (it embeds truck.status/archivedAt).
 * Archive/restore ALSO invalidates the compliance expiring root, because the
 * expiring reader drops a retired unit's documents.
 *
 * Falsified by deleting the `fleetKey` invalidation from either hook → red.
 */
beforeEach(() => query.invalidateQueries.mockClear());

describe("fleet-units cache coherence", () => {
  it("useUpdateFleetUnit invalidates unit → root → selector → drivers", () => {
    const m = useUpdateFleetUnit("truck", "t1") as unknown as CapturedMutation;
    m.onSuccess?.({ kind: "truck", unit: { id: "t1" } }, { make: "x" });
    expect(query.invalidateQueries.mock.calls).toEqual([
      [{ queryKey: fleetUnitKey("truck", "t1") }],
      [{ queryKey: fleetUnitsKeyRoot }],
      [{ queryKey: fleetKey }],
      [{ queryKey: driversKey }],
    ]);
  });

  it("useSetFleetUnitArchived additionally invalidates the compliance expiring root", () => {
    const m = useSetFleetUnitArchived("trailer", "tr1") as unknown as CapturedMutation;
    m.onSuccess?.({ kind: "trailer", unit: { id: "tr1" } }, true);
    expect(query.invalidateQueries.mock.calls).toEqual([
      [{ queryKey: fleetUnitKey("trailer", "tr1") }],
      [{ queryKey: fleetUnitsKeyRoot }],
      [{ queryKey: fleetKey }],
      [{ queryKey: driversKey }],
      [{ queryKey: complianceExpiringKeyRoot }],
    ]);
  });
});
