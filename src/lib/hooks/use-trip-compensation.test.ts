import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { invalidateTripCaches, tripCompensationKey } from "./trip-keys";

function text(path: string): string {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

/** Source of one exported hook, so a per-hook claim cannot be satisfied by a sibling. */
function hookSource(name: string): string {
  const source = text("src/lib/hooks/use-trip-compensation.ts");
  const start = source.indexOf(`export function ${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  const next = source.indexOf("\nexport function ", start + 1);
  return source.slice(start, next === -1 ? source.length : next);
}

describe("Trip compensation cache coherence (C-4)", () => {
  it("routes every driver-pay WRITE through the sanctioned invalidation fan-out", () => {
    const confirm = hookSource("useConfirmTripCompensation");
    const voidPay = hookSource("useVoidTripCompensation");

    expect(confirm).toContain("useMutation<");
    expect(confirm).toContain('method: "POST"');
    expect(confirm).toContain("await invalidateTripCaches(queryClient)");
    expect(voidPay).toContain("useMutation<");
    expect(voidPay).toContain('method: "DELETE"');
    expect(voidPay).toContain("await invalidateTripCaches(queryClient)");
  });

  it("keeps the manual PREVIEW a pure calculation that invalidates nothing", () => {
    const previewHook = hookSource("useTripCompensationPreview");

    expect(previewHook).toContain("/compensation/preview`");
    expect(previewHook).toContain("manualDriverPayCents");
    expect(previewHook).not.toContain("invalidateTripCaches");
    expect(previewHook).not.toContain("useQueryClient");
  });

  it("validates every compensation body before it can reach a money formatter", () => {
    const source = text("src/lib/hooks/use-trip-compensation.ts");

    expect(source.match(/readTripCompensationResponse\(/g)?.length).toBeGreaterThanOrEqual(3);
    expect(source).toContain('"response_invalid"');
  });

  it("does not re-issue a refused compensation GET on every window focus", () => {
    expect(hookSource("useTripCompensation")).toContain("refetchOnWindowFocus: false");
  });

  it("keeps the Financial tab's writes on those hooks instead of a bare fetch", () => {
    const source = text("src/components/trips/trip-financial-tab.tsx");

    expect(source).toContain("useConfirmTripCompensation");
    expect(source).toContain("useVoidTripCompensation");
    expect(source).toContain("useTripCompensationPreview");
    expect(source).not.toContain("fetch(");
    expect(source).not.toContain("requestJson");
    // The manual amount becomes cents exactly once, through money.ts.
    expect(source).toContain("parseManualDriverPayDollars");
    expect(source).not.toContain("parseFloat");
    expect(source).not.toContain("Number(");
  });

  it("never retries a compensation read, because each refusal is a state to name", () => {
    expect(text("src/lib/hooks/use-trip-compensation.ts")).toContain("retry: false");
  });

  it("refreshes the compensation read on any Trip write via the tripKey prefix", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const queryKey = tripCompensationKey("trip-1");
    queryClient.setQueryData(queryKey, { tripId: "trip-1" });
    const queryFn = vi.fn().mockResolvedValue({ tripId: "trip-1" });
    const observer = new QueryObserver(queryClient, {
      queryKey,
      queryFn,
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => undefined);

    await invalidateTripCaches(queryClient);

    expect(queryFn).toHaveBeenCalled();
    unsubscribe();
    queryClient.clear();
  });
});
