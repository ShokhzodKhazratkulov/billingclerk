import { describe, expect, it, vi } from "vitest";

const invalidateQueries = vi.fn(async (...args: [{ queryKey: readonly unknown[] }]) => { void args; });
const useMutation = vi.fn((options: unknown) => options);

vi.mock("@tanstack/react-query", () => ({
  useMutation: (options: unknown) => useMutation(options),
  useQueryClient: () => ({ invalidateQueries }),
}));
vi.mock("./request-json", () => ({ requestJson: vi.fn() }));

import {
  useUpdateSettlementProposal,
  useUpdateSettlementRecurringWaive,
} from "./use-settlement-proposals";

describe("useUpdateSettlementProposal invalidation", () => {
  it("invalidates settlements, weekly delivery, TMA, and dependent money caches", async () => {
    const options = useUpdateSettlementProposal() as unknown as { onSuccess: () => Promise<void> };
    await options.onSuccess();
    const keys = invalidateQueries.mock.calls.map((call) => call[0].queryKey);
    expect(keys).toContainEqual(["settlements"]);
    expect(keys).toContainEqual(["settlement-statement"]);
    expect(keys).toContainEqual(["weekly-statements"]);
    expect(keys).toContainEqual(["tma", "settlement"]);
    expect(keys).toContainEqual(["loads"]);
    expect(keys).toContainEqual(["deduction-plans"]);
    expect(keys).toContainEqual(["recurring-deductions"]);
    expect(keys).toContainEqual(["trips", "analytics"]);
  });

  it("uses the same complete invalidation set for a recurring waiver", async () => {
    invalidateQueries.mockClear();
    const options = useUpdateSettlementRecurringWaive() as unknown as { onSuccess: () => Promise<void> };
    await options.onSuccess();
    const keys = invalidateQueries.mock.calls.map((call) => call[0].queryKey);
    expect(keys).toContainEqual(["settlements"]);
    expect(keys).toContainEqual(["weekly-statements"]);
    expect(keys).toContainEqual(["tma", "settlement"]);
    expect(keys).toContainEqual(["loads"]);
  });
});
