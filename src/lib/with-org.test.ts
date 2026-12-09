/**
 * withOrg — unit tests (prisma mocked; the live RLS behavior itself is proven
 * by rls-coverage.test.ts against a real DB).
 *
 * Covers the fail-loud orgId validation (a bad orgId must throw BEFORE any
 * transaction opens — silently scoping to deny-all would be a mystery
 * "no data"), the GUC binding (set_config runs on the SAME tx the caller's
 * queries use, with the exact orgId, before the callback), and the widened
 * transaction timeouts for multi-statement spans.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./db", () => ({
  default: { $transaction: vi.fn() },
}));

import prisma from "./db";
import { withOrg } from "./with-org";

const $transaction = vi.mocked(prisma.$transaction);

/** Fake tx whose $executeRaw records the tagged-template call. */
function makeTx() {
  return { $executeRaw: vi.fn(async () => 1) };
}

beforeEach(() => {
  $transaction.mockReset();
});

describe("withOrg orgId validation (throws before any transaction)", () => {
  it.each([
    ["empty string", ""],
    ["SQL-ish injection attempt", "org1'; DROP TABLE loads; --"],
    ["whitespace", "org 1"],
    ["quote", 'org"1'],
  ])("rejects %s", async (_label, bad) => {
    await expect(withOrg(bad, async () => 42)).rejects.toThrow(/invalid orgId/);
    expect($transaction).not.toHaveBeenCalled();
  });

  it("accepts the charset the app actually generates (cuid, org_default, hyphens)", async () => {
    const tx = makeTx();
    $transaction.mockImplementation((async (fn: (t: unknown) => Promise<unknown>) => fn(tx)) as never);
    for (const ok of ["cmc1abc2def3ghi4jkl5mno6", "org_default", "abc-123_XYZ"]) {
      await expect(withOrg(ok, async () => "ok")).resolves.toBe("ok");
    }
  });
});

describe("withOrg GUC-scoped transaction", () => {
  it("sets app.current_org on the SAME tx before running the callback, and returns its result", async () => {
    const tx = makeTx();
    $transaction.mockImplementation((async (fn: (t: unknown) => Promise<unknown>) => fn(tx)) as never);

    const order: string[] = [];
    tx.$executeRaw.mockImplementation(async () => {
      order.push("guc");
      return 1;
    });

    const result = await withOrg("org1", async (innerTx) => {
      order.push("callback");
      expect(innerTx).toBe(tx);
      return 42;
    });

    expect(result).toBe(42);
    expect(order).toEqual(["guc", "callback"]);
    // Tagged template call: (strings, ...values) — the orgId must be a bound
    // parameter (value), never concatenated into the SQL string.
    const [strings, value] = tx.$executeRaw.mock.calls[0] as unknown as [TemplateStringsArray, string];
    expect(strings.join("?")).toContain("set_config('app.current_org'");
    expect(value).toBe("org1");
  });

  it("widens the transaction timeouts for multi-statement spans", async () => {
    const tx = makeTx();
    $transaction.mockImplementation((async (fn: (t: unknown) => Promise<unknown>) => fn(tx)) as never);
    await withOrg("org1", async () => null);
    expect($transaction.mock.calls[0][1]).toEqual({ timeout: 15_000, maxWait: 5_000 });
  });

  it("adds RepeatableRead only for an explicit read-snapshot caller", async () => {
    const tx = makeTx();
    $transaction.mockImplementation((async (fn: (t: unknown) => Promise<unknown>) => fn(tx)) as never);

    await withOrg("org1", async () => null, {
      isolationLevel: "RepeatableRead",
    });

    expect($transaction.mock.calls[0][1]).toEqual({
      timeout: 15_000,
      maxWait: 5_000,
      isolationLevel: "RepeatableRead",
    });
  });

  it("allows deadline-driven callers to narrow pool and transaction budgets", async () => {
    const tx = makeTx();
    $transaction.mockImplementation((async (fn: (t: unknown) => Promise<unknown>) => fn(tx)) as never);

    await withOrg("org1", async () => null, {
      timeoutMs: 900,
      maxWaitMs: 400,
    });

    expect($transaction.mock.calls[0][1]).toEqual({
      timeout: 900,
      maxWait: 400,
    });
  });

  it("rejects invalid transaction budgets before opening a transaction", async () => {
    await expect(
      withOrg("org1", async () => null, { timeoutMs: 0 })
    ).rejects.toThrow(/timeoutMs/);
    await expect(
      withOrg("org1", async () => null, { maxWaitMs: Number.NaN })
    ).rejects.toThrow(/maxWaitMs/);
    expect($transaction).not.toHaveBeenCalled();
  });

  it("propagates the callback's rejection (no swallow)", async () => {
    const tx = makeTx();
    $transaction.mockImplementation((async (fn: (t: unknown) => Promise<unknown>) => fn(tx)) as never);
    await expect(withOrg("org1", async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
  });
});
