import { beforeEach, describe, expect, it, vi } from "vitest";
const query = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({ useMutation: vi.fn((o: unknown) => o), useQuery: vi.fn(), useQueryClient: vi.fn(() => ({ invalidateQueries: query.invalidateQueries })) }));
import { insuranceKeyRoot, policyKey, useCancelPolicy, useCreatePolicy, useUpdatePolicy } from "./use-insurance";
interface Captured { onSuccess?: (d?: unknown, v?: unknown) => void }
beforeEach(() => query.invalidateQueries.mockClear());
describe("insurance cache coherence (C-4)", () => {
  it("useCreatePolicy invalidates the root", () => {
    (useCreatePolicy() as unknown as Captured).onSuccess?.({});
    expect(query.invalidateQueries.mock.calls).toEqual([[{ queryKey: insuranceKeyRoot }]]);
  });
  it.each([["useUpdatePolicy", () => useUpdatePolicy("p1")], ["useCancelPolicy", () => useCancelPolicy("p1")]])("%s invalidates the bound policy, then the root", (_n, make) => {
    (make() as unknown as Captured).onSuccess?.({});
    expect(query.invalidateQueries.mock.calls).toEqual([[{ queryKey: policyKey("p1") }], [{ queryKey: insuranceKeyRoot }]]);
  });
});
