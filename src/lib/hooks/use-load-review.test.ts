import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invalidateQueries: vi.fn(), requestJson: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({
  useMutation: vi.fn((options: unknown) => options),
  useQueryClient: vi.fn(() => ({ invalidateQueries: mocks.invalidateQueries })),
}));
vi.mock("@/lib/hooks/request-json", () => ({
  requestJson: (...args: unknown[]) => mocks.requestJson(...args),
}));

import { useConfirmLoadReview } from "@/lib/hooks/use-load-review";

describe("useConfirmLoadReview", () => {
  it("keeps the existing governed review route", async () => {
    const mutation = useConfirmLoadReview() as unknown as {
      mutationFn: (loadId: string) => Promise<unknown>;
    };
    await mutation.mutationFn("load/with space");
    expect(mocks.requestJson).toHaveBeenCalledWith(
      "/api/loads/load%2Fwith%20space/review",
      { method: "POST" }
    );
  });

  it("refreshes the same load history after confirmation", () => {
    const mutation = useConfirmLoadReview() as unknown as {
      onSuccess: (data: unknown, loadId: string) => void;
    };
    mutation.onSuccess({}, "load1");
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["audit", "load", "load1"] });
  });
});
