import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ default: {} }));
const observe = vi.hoisted(() => ({ captureError: vi.fn() }));
vi.mock("@/lib/observe", () => ({ captureError: observe.captureError }));

import type { Prisma } from "@prisma/client";
import { applyWaveDFinalize, precheckWaveDFinalize, reverseWaveDVoid } from "./finalize-sources";

const line = (id: string, sourceType: string, amountCents: number, snap: Record<string, unknown> = {}) => ({ id, kind: sourceType === "escrow-release" ? "escrow-release" : "deduction", sourceType, amountCents, sourceSnapshot: { version: 1, ...snap } });
function tx(o: { account?: { pendingReleaseCents: number; targetCents: number } | null; settled?: Array<{ sourceType: string; amountCents: number; waivedAt: null }>; fuelLive?: boolean; restoreCount?: number; consumeCount?: number; stampCount?: number }) {
  return {
    driverEscrowAccount: {
      findFirst: vi.fn(async () => o.account ?? null),
      updateMany: vi.fn(async (args: { data?: Record<string, unknown> }) => ({ count: args.data && "pendingReleaseCents" in args.data && (args.data.pendingReleaseCents as number) === 0 ? (o.consumeCount ?? 1) : (o.restoreCount ?? 1) })),
    },
    settlementLine: { findMany: vi.fn(async () => o.settled ?? []) },
    fuelTransaction: { findFirst: vi.fn(async () => (o.fuelLive === false ? null : { id: "f1" })), updateMany: vi.fn(async () => ({ count: o.stampCount ?? 1 })) },
  } as unknown as Prisma.TransactionClient;
}
const current = (lines: ReturnType<typeof line>[]) => ({ id: "s1", driverId: "d1", lines });
const contributed = (cents: number) => [{ sourceType: "escrow-contribution", amountCents: cents, waivedAt: null }];

describe("precheckWaveDFinalize — the finalize-time re-derivation (adversarial review 2026-09-07)", () => {
  it("a release larger than the balance UNDER THE LOCK is stale even when it still matches the request", async () => {
    const t = tx({ account: { pendingReleaseCents: 25_000, targetCents: 100_000 }, settled: contributed(10_000) });
    expect(await precheckWaveDFinalize(t, "org", current([line("l1", "escrow-release", 25_000)]))).toEqual({ stale: "escrow-release" });
  });
  it("a release that matches the request and fits the balance passes; a changed request is stale", async () => {
    const ok = tx({ account: { pendingReleaseCents: 25_000, targetCents: 100_000 }, settled: contributed(25_000) });
    expect(await precheckWaveDFinalize(ok, "org", current([line("l1", "escrow-release", 25_000)]))).toEqual({ ok: { releaseCents: 25_000, fuel: [] } });
    const changed = tx({ account: { pendingReleaseCents: 20_000, targetCents: 100_000 }, settled: contributed(25_000) });
    expect(await precheckWaveDFinalize(changed, "org", current([line("l1", "escrow-release", 25_000)]))).toEqual({ stale: "escrow-release" });
  });
  it("a contribution that would pass the target (two drafts assembled at the same balance) is stale", async () => {
    const t = tx({ account: { pendingReleaseCents: 0, targetCents: 60_000 }, settled: contributed(50_000) });
    expect(await precheckWaveDFinalize(t, "org", current([line("l1", "escrow-contribution", 50_000)]))).toEqual({ stale: "escrow-contribution" });
    const fits = tx({ account: { pendingReleaseCents: 0, targetCents: 100_000 }, settled: contributed(50_000) });
    expect(await precheckWaveDFinalize(fits, "org", current([line("l1", "escrow-contribution", 50_000)]))).toEqual({ ok: { releaseCents: 0, fuel: [] } });
  });
  it("a fuel line whose purchase is no longer live/flagged/unstamped is stale; a live one is stamped by apply", async () => {
    const gone = tx({ fuelLive: false });
    expect(await precheckWaveDFinalize(gone, "org", current([line("l1", "fuel-chargeback", 3_500, { fuelTransactionId: "f1" })]))).toEqual({ stale: "fuel-chargeback" });
    const live = tx({});
    const pre = await precheckWaveDFinalize(live, "org", current([line("l1", "fuel-chargeback", 3_500, { fuelTransactionId: "f1" })]));
    expect(pre).toEqual({ ok: { releaseCents: 0, fuel: [{ fuelTransactionId: "f1", lineId: "l1" }] } });
    await applyWaveDFinalize(live, "org", current([]), (pre as { ok: { releaseCents: number; fuel: [] } }).ok);
    const short = tx({ stampCount: 0 });
    await expect(applyWaveDFinalize(short, "org", current([]), { releaseCents: 0, fuel: [{ fuelTransactionId: "f1", lineId: "l1" }] })).rejects.toThrow(/shortfall/);
  });
});

describe("reverseWaveDVoid — restore is reported honestly", () => {
  it("restores the release sum once; when a newer request occupies the slot it says so and alarms", async () => {
    const t = tx({ restoreCount: 1 });
    expect(await reverseWaveDVoid(t, "org", current([line("l1", "escrow-release", 25_000, { entry: "release", reason: "Left" })]))).toEqual({ releasedFuelCount: 0, restoredReleaseCents: 25_000, releaseRestoreBlocked: false });
    const blocked = tx({ restoreCount: 0 });
    expect(await reverseWaveDVoid(blocked, "org", current([line("l1", "escrow-release", 25_000, { entry: "release", reason: "Left" })]))).toEqual({ releasedFuelCount: 0, restoredReleaseCents: 0, releaseRestoreBlocked: true });
    expect(observe.captureError).toHaveBeenCalledTimes(1);
  });
});
