import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));

vi.mock("@tanstack/react-query", () => ({
  useMutation: vi.fn((options: unknown) => options),
  useQuery: vi.fn(),
  useQueryClient: vi.fn(() => ({ invalidateQueries: query.invalidateQueries })),
}));

import {
  roadsideInspectionKey,
  roadsideKeyRoot,
  useAddViolation,
  useArchiveInspection,
  useCertifyInspection,
  useCreateInspection,
  useInspectionStatusAction,
  useRemoveViolation,
  useUpdateInspectionHeader,
  useUpdateViolation,
  useUploadInspectionReport,
} from "./use-roadside";

interface CapturedMutation {
  onSuccess?: (data?: unknown) => void;
}

/**
 * C-4 cache coherence (ARCH-SPEC-tree2 §5.6 / §8.13), the
 * compliance-invalidation.test.ts instrument: every roadside mutation
 * invalidates, IN ORDER, the open drawer's inspection key (when an id is
 * bound) then roadsideKeyRoot (every list variant — the list carries the
 * server-derived rollup), and NOTHING else (no driversKey/fleetKey —
 * nothing there reads roadside data, §0.6).
 *
 * Falsified by deleting the root invalidation from useRoadsideMutation →
 * nine reds.
 */
beforeEach(() => query.invalidateQueries.mockClear());

const ID = "insp_1";
const BOUND = [[{ queryKey: roadsideInspectionKey(ID) }], [{ queryKey: roadsideKeyRoot }]];

describe("roadside cache coherence", () => {
  it("useCreateInspection (no id bound) invalidates ONLY the root", () => {
    const mutation = useCreateInspection() as unknown as CapturedMutation;
    mutation.onSuccess?.({ inspection: { id: ID } });
    expect(query.invalidateQueries.mock.calls).toEqual([[{ queryKey: roadsideKeyRoot }]]);
  });

  it.each([
    ["useUpdateInspectionHeader", () => useUpdateInspectionHeader(ID)],
    ["useAddViolation", () => useAddViolation(ID)],
    ["useUpdateViolation", () => useUpdateViolation(ID)],
    ["useRemoveViolation", () => useRemoveViolation(ID)],
    ["useCertifyInspection", () => useCertifyInspection(ID)],
    ["useInspectionStatusAction", () => useInspectionStatusAction(ID)],
    ["useArchiveInspection", () => useArchiveInspection(ID)],
    ["useUploadInspectionReport", () => useUploadInspectionReport(ID)],
  ])("%s invalidates the open inspection THEN the root, nothing else", (_name, build) => {
    const mutation = build() as unknown as CapturedMutation;
    mutation.onSuccess?.({});
    expect(query.invalidateQueries.mock.calls).toEqual(BOUND);
  });

  it("the inspection key is a CHILD of the root, so the root invalidation reaches every open drawer too", () => {
    expect(roadsideInspectionKey(ID).slice(0, roadsideKeyRoot.length)).toEqual([...roadsideKeyRoot]);
  });
});
