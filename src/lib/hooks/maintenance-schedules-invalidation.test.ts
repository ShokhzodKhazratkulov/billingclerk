import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({
  useMutation: vi.fn((options: unknown) => options),
  useQuery: vi.fn(),
  useQueryClient: vi.fn(() => ({ invalidateQueries: query.invalidateQueries })),
}));

import { fleetUnitsKeyRoot } from "./use-fleet-units";
import { maintenanceSchedulesKeyRoot, useCreateSchedule, useMarkScheduleServiced, useUpdateSchedule } from "./use-maintenance-schedules";

interface CapturedMutation { onSuccess?: (data?: unknown, vars?: unknown) => void }
beforeEach(() => query.invalidateQueries.mockClear());

describe("schedule cache coherence (C-4)", () => {
  it.each([
    ["useCreateSchedule", () => useCreateSchedule()],
    ["useUpdateSchedule", () => useUpdateSchedule()],
    ["useMarkScheduleServiced", () => useMarkScheduleServiced()],
  ])("%s invalidates schedules root → fleet-units root", (_n, make) => {
    (make() as unknown as CapturedMutation).onSuccess?.({});
    expect(query.invalidateQueries.mock.calls).toEqual([[{ queryKey: maintenanceSchedulesKeyRoot }], [{ queryKey: fleetUnitsKeyRoot }]]);
  });
});
