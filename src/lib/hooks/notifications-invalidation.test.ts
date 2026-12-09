import { beforeEach, describe, expect, it, vi } from "vitest";
const query = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({ useMutation: vi.fn((o: unknown) => o), useQuery: vi.fn(), useQueryClient: vi.fn(() => ({ invalidateQueries: query.invalidateQueries })) }));
import { notificationsKeyRoot, useUpdateNotificationRules } from "./use-notifications";
interface Captured { onSuccess?: (d?: unknown, v?: unknown) => void }
beforeEach(() => query.invalidateQueries.mockClear());
describe("notification rules cache coherence (C-4)", () => {
  it("useUpdateNotificationRules invalidates the notifications root (rules + bell)", () => {
    (useUpdateNotificationRules() as unknown as Captured).onSuccess?.({});
    expect(query.invalidateQueries.mock.calls).toEqual([[{ queryKey: notificationsKeyRoot }]]);
  });
});
