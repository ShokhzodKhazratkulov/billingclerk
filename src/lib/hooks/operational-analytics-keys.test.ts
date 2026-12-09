import type { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { invalidateOperationalAnalytics } from "./operational-analytics-keys";

describe("invalidateOperationalAnalytics", () => {
  it("refreshes Dashboard revenue, Reports P&L, and Trip analytics together", async () => {
    const invalidateQueries = vi.fn().mockResolvedValue(undefined);
    const queryClient = { invalidateQueries } as unknown as QueryClient;

    await invalidateOperationalAnalytics(queryClient);

    expect(invalidateQueries.mock.calls.map(([input]) => input.queryKey)).toEqual([
      ["analytics", "revenue"],
      ["pnl"],
      ["trips", "analytics"],
      ["fleet-economics"],
    ]);
  });
});
