import { beforeEach, describe, expect, it, vi } from "vitest";
const query = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({ useMutation: vi.fn((o: unknown) => o), useQuery: vi.fn(), useQueryClient: vi.fn(() => ({ invalidateQueries: query.invalidateQueries })) }));
import { fleetUnitsKeyRoot } from "./use-fleet-units";
import { maintenanceSchedulesKeyRoot } from "./use-maintenance-schedules";
import { fleetEconomicsKeyRoot, iftaKeyRoot } from "./operational-analytics-keys";
import { fuelKeyRoot, useCreateFuel, useImportFuel, useUpdateFuel, useVoidFuel } from "./use-fuel";
interface Captured { onSuccess?: (d?: unknown, v?: unknown) => void }
beforeEach(() => query.invalidateQueries.mockClear());
describe("fuel cache coherence (C-4)", () => {
  it.each([["useCreateFuel", () => useCreateFuel()], ["useUpdateFuel", () => useUpdateFuel()], ["useVoidFuel", () => useVoidFuel()], ["useImportFuel", () => useImportFuel()]])(
    "%s invalidates fuel → fleet-units → schedules → economics → ifta", (_n, make) => {
      (make() as unknown as Captured).onSuccess?.({});
      expect(query.invalidateQueries.mock.calls).toEqual([[{ queryKey: fuelKeyRoot }], [{ queryKey: fleetUnitsKeyRoot }], [{ queryKey: maintenanceSchedulesKeyRoot }], [{ queryKey: fleetEconomicsKeyRoot }], [{ queryKey: iftaKeyRoot }]]);
    }
  );
});
