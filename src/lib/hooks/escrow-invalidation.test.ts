import { beforeEach, describe, expect, it, vi } from "vitest";
const query = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({ useMutation: vi.fn((o: unknown) => o), useQuery: vi.fn(), useQueryClient: vi.fn(() => ({ invalidateQueries: query.invalidateQueries })) }));
import { escrowKey, useCancelEscrowRelease, useRequestEscrowRelease, useSetEscrowStatus, useUpsertEscrow } from "./use-escrow";
interface Captured { onSuccess?: (d?: unknown, v?: unknown) => void }
beforeEach(() => query.invalidateQueries.mockClear());
describe("escrow cache coherence (C-4)", () => {
  it.each([["useUpsertEscrow", () => useUpsertEscrow("d1")], ["useRequestEscrowRelease", () => useRequestEscrowRelease("d1")], ["useCancelEscrowRelease", () => useCancelEscrowRelease("d1")], ["useSetEscrowStatus", () => useSetEscrowStatus("d1")]])("%s invalidates the driver's escrow key", (_n, make) => {
    (make() as unknown as Captured).onSuccess?.({});
    expect(query.invalidateQueries.mock.calls).toEqual([[{ queryKey: escrowKey("d1") }]]);
  });
});
