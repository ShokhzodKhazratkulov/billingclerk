import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const query = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));

vi.mock("@tanstack/react-query", () => ({
  useMutation: vi.fn((options: unknown) => options),
  useQuery: vi.fn(),
  useQueryClient: vi.fn(() => ({ invalidateQueries: query.invalidateQueries })),
}));
vi.mock("@/components/kit/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { claimsKeyRoot, invalidateClaimCaches } from "./claim-keys";
import { accidentsKeyRoot } from "./accident-key-root";
import { loadsKey } from "./load-keys";
import { inspectionKeyRoot } from "./use-inspections";
import { settlementsKey } from "./settlement-keys";
import {
  useAddClaimCost,
  useCreateClaim,
  useLinkDamages,
  useTransitionClaim,
  useUnlinkDamage,
  useUpdateClaim,
  useUpdateLinkDetails,
  useUploadRepairInvoice,
  useVoidClaimCost,
} from "./use-claims";

interface CapturedMutation {
  onSuccess?: (data?: unknown) => void;
  onSettled?: (data?: unknown, error?: Error | null) => Promise<void>;
}

beforeEach(() => {
  query.invalidateQueries.mockReset();
  query.invalidateQueries.mockResolvedValue(undefined);
});

/**
 * C-4 cache coherence (spec §0.6/§8.10). `invalidateClaimCaches` covers
 * EXACTLY claims + loads + inspection + accident families — and NOT settlements
 * (nothing this tree writes changes a settlement; adding it would be a lie
 * this test would then enshrine). Every mutation hook is wired through it.
 */
describe("claim cache coherence", () => {
  it("invalidateClaimCaches hits exactly claims, loads, inspections and accidents — never settlements", async () => {
    await invalidateClaimCaches({ invalidateQueries: query.invalidateQueries });
    const keys = query.invalidateQueries.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown }).queryKey)).sort();
    expect(keys).toEqual([
      JSON.stringify(accidentsKeyRoot),
      JSON.stringify(claimsKeyRoot),
      JSON.stringify(inspectionKeyRoot),
      JSON.stringify(loadsKey),
    ].sort());
    expect(keys).not.toContain(JSON.stringify(settlementsKey));
  });

  const hooks: Array<[string, () => CapturedMutation]> = [
    ["useCreateClaim", () => useCreateClaim() as unknown as CapturedMutation],
    ["useUpdateClaim", () => useUpdateClaim("c1") as unknown as CapturedMutation],
    ["useTransitionClaim", () => useTransitionClaim("c1") as unknown as CapturedMutation],
    ["useLinkDamages", () => useLinkDamages("c1") as unknown as CapturedMutation],
    ["useUnlinkDamage", () => useUnlinkDamage("c1") as unknown as CapturedMutation],
    ["useUpdateLinkDetails", () => useUpdateLinkDetails("c1") as unknown as CapturedMutation],
    ["useUploadRepairInvoice", () => useUploadRepairInvoice("c1") as unknown as CapturedMutation],
    ["useAddClaimCost", () => useAddClaimCost("c1") as unknown as CapturedMutation],
    ["useVoidClaimCost", () => useVoidClaimCost("c1") as unknown as CapturedMutation],
  ];
  for (const [name, make] of hooks) {
    it(`${name} invalidates the exact claim cache set after either outcome`, async () => {
      const mutation = make();
      await mutation.onSettled?.({ claim: { version: 1 } }, null);
      const keys = query.invalidateQueries.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown }).queryKey)).sort();
      expect(keys).toEqual([
        JSON.stringify(accidentsKeyRoot),
        JSON.stringify(claimsKeyRoot),
        JSON.stringify(inspectionKeyRoot),
        JSON.stringify(loadsKey),
      ].sort());
    });
  }

  it("invalidates every affected family after an ambiguous mutation failure", async () => {
    const mutation = useUpdateClaim("c1") as unknown as CapturedMutation;
    await mutation.onSettled?.(undefined, new Error("response lost after commit"));
    const keys = query.invalidateQueries.mock.calls
      .map((call) => JSON.stringify((call[0] as { queryKey: unknown }).queryKey))
      .sort();
    expect(keys).toEqual([
      JSON.stringify(accidentsKeyRoot),
      JSON.stringify(claimsKeyRoot),
      JSON.stringify(inspectionKeyRoot),
      JSON.stringify(loadsKey),
    ].sort());
  });

  it("awaits every affected cache before completing mutation settlement", async () => {
    const releases: Array<() => void> = [];
    query.invalidateQueries.mockImplementation(
      () => new Promise<void>((resolve) => releases.push(resolve))
    );
    const consumerSettled = vi.fn();
    const mutation = useUpdateClaim("c1", {
      onSettled: () => consumerSettled(),
    }) as unknown as CapturedMutation;

    const settlement = mutation.onSettled?.({}, null);
    expect(consumerSettled).not.toHaveBeenCalled();
    releases.forEach((release) => release());
    await settlement;
    expect(consumerSettled).toHaveBeenCalledOnce();
  });

  it("every mutation in use-claims.ts is wired through the one wrapper (source scan, comment-stripped)", () => {
    const src = readFileSync(join(__dirname, "use-claims.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    const useMutationCalls = (src.match(/\buseMutation</g) ?? []).length;
    const invalidateCalls = (src.match(/\binvalidateClaimCaches\(/g) ?? []).length;
    expect(useMutationCalls).toBe(1);
    expect(invalidateCalls).toBe(1);
    const exportedMutationHooks = (src.match(/^export function use(?!Claims\b|Claim\b)\w+\(/gm) ?? []).length;
    const wrapperUses = (src.match(/\buseClaimMutation</g) ?? []).length - 1; // minus the declaration
    expect(exportedMutationHooks).toBe(hooks.length);
    expect(wrapperUses).toBe(hooks.length);
  });
});
