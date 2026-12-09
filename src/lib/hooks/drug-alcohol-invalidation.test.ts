import { beforeEach, describe, expect, it, vi } from "vitest";
const query = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({ useMutation: vi.fn((o: unknown) => o), useQuery: vi.fn(), useQueryClient: vi.fn(() => ({ invalidateQueries: query.invalidateQueries })) }));
import { daKeyRoot, daTestKey, useCreateDaTest, useEnrollDaDriver, useUpdateDaMembership, useUpdateDaTest, useVoidDaTest } from "./use-drug-alcohol";
interface Captured { onSuccess?: (d?: unknown, v?: unknown) => void }
beforeEach(() => query.invalidateQueries.mockClear());
describe("drug & alcohol cache coherence (C-4)", () => {
  it.each([["useCreateDaTest", () => useCreateDaTest()], ["useEnrollDaDriver", () => useEnrollDaDriver()], ["useUpdateDaMembership", () => useUpdateDaMembership()]])("%s invalidates the register root", (_n, make) => {
    (make() as unknown as Captured).onSuccess?.({});
    expect(query.invalidateQueries.mock.calls).toEqual([[{ queryKey: daKeyRoot }]]);
  });
  it.each([["useUpdateDaTest", () => useUpdateDaTest("t1")], ["useVoidDaTest", () => useVoidDaTest("t1")]])("%s invalidates the bound test, then the root", (_n, make) => {
    (make() as unknown as Captured).onSuccess?.({});
    expect(query.invalidateQueries.mock.calls).toEqual([[{ queryKey: daTestKey("t1") }], [{ queryKey: daKeyRoot }]]);
  });
});
