import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({
  useMutation: vi.fn((options: unknown) => options),
  useQuery: vi.fn(),
  useQueryClient: vi.fn(() => ({ invalidateQueries: query.invalidateQueries })),
}));

import { fleetUnitsKeyRoot } from "./use-fleet-units";
import { maintenanceSchedulesKeyRoot } from "./use-maintenance-schedules";
import { fleetEconomicsKeyRoot } from "./operational-analytics-keys";
import {
  useAddWorkOrderLine, useCreateWorkOrder, useLinkWorkOrderDefect, useRemoveWorkOrderLine, useUpdateWorkOrder, useUpdateWorkOrderLine,
  useWorkOrderStatusAction, workOrderKey, workOrdersKeyRoot,
} from "./use-work-orders";

interface CapturedMutation { onSuccess?: (data?: unknown, vars?: unknown) => void }

/** C-4: every bound mutation invalidates order → work-orders root → fleet-units
 *  root, in that order; create (no id) skips the first. Falsified by dropping
 *  the fleetUnitsKeyRoot invalidation → seven reds. */
beforeEach(() => query.invalidateQueries.mockClear());
const ID = "wo_1";
const BOUND = [[{ queryKey: workOrderKey(ID) }], [{ queryKey: workOrdersKeyRoot }], [{ queryKey: fleetUnitsKeyRoot }], [{ queryKey: maintenanceSchedulesKeyRoot }], [{ queryKey: fleetEconomicsKeyRoot }]];

describe("work-order cache coherence", () => {
  it("useCreateWorkOrder invalidates root + fleet-units + schedules (no id bound)", () => {
    (useCreateWorkOrder() as unknown as CapturedMutation).onSuccess?.({ order: { id: ID } });
    expect(query.invalidateQueries.mock.calls).toEqual([[{ queryKey: workOrdersKeyRoot }], [{ queryKey: fleetUnitsKeyRoot }], [{ queryKey: maintenanceSchedulesKeyRoot }], [{ queryKey: fleetEconomicsKeyRoot }]]);
  });
  it.each([
    ["useUpdateWorkOrder", () => useUpdateWorkOrder(ID)],
    ["useAddWorkOrderLine", () => useAddWorkOrderLine(ID)],
    ["useUpdateWorkOrderLine", () => useUpdateWorkOrderLine(ID)],
    ["useRemoveWorkOrderLine", () => useRemoveWorkOrderLine(ID)],
    ["useWorkOrderStatusAction", () => useWorkOrderStatusAction(ID)],
    ["useLinkWorkOrderDefect", () => useLinkWorkOrderDefect(ID)],
  ])("%s invalidates order → root → fleet-units → schedules → economics", (_name, make) => {
    (make() as unknown as CapturedMutation).onSuccess?.({});
    expect(query.invalidateQueries.mock.calls).toEqual(BOUND);
  });
});
