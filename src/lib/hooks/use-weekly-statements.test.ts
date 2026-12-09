import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invalidateQueries: vi.fn(),
  requestJson: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
  useMutation: vi.fn((options: unknown) => options),
  useQuery: vi.fn((options: unknown) => options),
  useQueryClient: vi.fn(() => ({ invalidateQueries: mocks.invalidateQueries })),
}));
vi.mock("./request-json", () => ({ requestJson: (...args: unknown[]) => mocks.requestJson(...args) }));

import {
  useSendWeeklyStatement,
  useWeeklyStatements,
  weeklyStatementsKey,
} from "./use-weekly-statements";

interface QueryOptions {
  queryKey: readonly unknown[];
  enabled: boolean;
  queryFn: () => Promise<unknown>;
}

interface MutationOptions {
  mutationFn: (input: { id: string; channel: "email" | "telegram" }) => Promise<unknown>;
  onSuccess: () => void;
}

beforeEach(() => vi.clearAllMocks());

describe("weekly statement hooks", () => {
  it("fetches one fleet-wide index for the exact visible week", async () => {
    mocks.requestJson.mockResolvedValue({ statements: [] });
    const query = useWeeklyStatements("2026-07-13", "2026-07-19", true) as unknown as QueryOptions;
    expect(query.queryKey).toEqual(weeklyStatementsKey("2026-07-13", "2026-07-19"));
    expect(query.enabled).toBe(true);
    await query.queryFn();
    expect(mocks.requestJson).toHaveBeenCalledWith(
      "/api/settlements/statement/weekly?from=2026-07-13&to=2026-07-19"
    );
  });

  it("sends with a unique request claim and refreshes the weekly index", async () => {
    mocks.requestJson.mockResolvedValue({ sent: true, channel: "telegram" });
    const mutation = useSendWeeklyStatement("2026-07-13", "2026-07-19") as unknown as MutationOptions;
    await mutation.mutationFn({ id: "stmt-1", channel: "telegram" });
    expect(mocks.requestJson).toHaveBeenCalledWith("/api/settlements/statement", expect.objectContaining({
      method: "POST",
      body: expect.stringMatching(/"id":"stmt-1".*"channel":"telegram".*"requestId":"[^"]+"/),
    }));
    mutation.onSuccess();
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({
      queryKey: weeklyStatementsKey("2026-07-13", "2026-07-19"),
    });
  });
});
