import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));

vi.mock("@tanstack/react-query", () => ({
  useMutation: vi.fn((options: unknown) => options),
  useQuery: vi.fn(),
  useQueryClient: vi.fn(() => ({ invalidateQueries: query.invalidateQueries })),
}));

import { complianceExpiringKeyRoot } from "./use-compliance";
import { complianceDocsKeyRoot } from "./use-compliance-docs";
import { complianceSettingsKey, useUpdateComplianceSettings } from "./use-compliance-settings";

interface CapturedMutation {
  onSuccess?: (data?: unknown) => void;
}

beforeEach(() => query.invalidateQueries.mockClear());

/**
 * C-4 cache coherence (§8.13, C1/C2/L4-F1): a lead-days save must repaint the
 * settings screen AND every reader of per-category thresholds — the nav
 * badge/Expiring tab (complianceExpiringKeyRoot) AND, since C1/C2 routed the
 * Documents/Units/Company slots tables' DQ pill through the SAME settings
 * map, complianceDocsKeyRoot too. Before C1/C2 this claim was FALSE (the
 * slots table was not a reader of thresholds at all, L4-F1); the assertion
 * below only became true once document-slots-table.tsx started consuming
 * useComplianceSettings. Falsification: drop any invalidation call below ->
 * this test goes red.
 */
describe("compliance settings cache coherence (FND-2)", () => {
  it("useUpdateComplianceSettings invalidates its own key, complianceExpiringKeyRoot, AND complianceDocsKeyRoot", () => {
    const mutation = useUpdateComplianceSettings() as unknown as CapturedMutation;
    mutation.onSuccess?.({ leadDaysByKey: {}, invalidKeys: [] });
    expect(query.invalidateQueries.mock.calls).toEqual([
      [{ queryKey: complianceSettingsKey }],
      [{ queryKey: complianceExpiringKeyRoot }],
      [{ queryKey: complianceDocsKeyRoot }],
    ]);
  });
});
