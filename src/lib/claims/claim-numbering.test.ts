import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { allocateClaimNumber, claimSequenceKey, formatClaimNumber } from "./claim-numbering";
import { allocateSequenceNumber, monthBucket } from "@/lib/sequence-numbering";

/** §8.17 — CLM-YYYYMM-NNNN, zero-pad, month bucket rollover, the SQL key. */
function fakeTx(values: string[]) {
  const calls: unknown[][] = [];
  const tx = {
    $queryRaw: vi.fn(async (...args: unknown[]) => {
      calls.push(args);
      return [{ value: values.shift() ?? "1" }];
    }),
  };
  return { tx: tx as unknown as Prisma.TransactionClient, calls };
}

describe("claim numbering", () => {
  it("formats CLM-YYYYMM-NNNN with zero padding", () => {
    expect(formatClaimNumber("202608", 1)).toBe("CLM-202608-0001");
    expect(formatClaimNumber("202612", 1234)).toBe("CLM-202612-1234");
    expect(formatClaimNumber("202701", 12345)).toBe("CLM-202701-12345");
  });

  it("buckets by UTC month and rolls the key over at the month boundary", () => {
    expect(monthBucket(new Date("2026-08-31T23:59:59.000Z"))).toBe("202608");
    expect(monthBucket(new Date("2026-09-01T00:00:00.000Z"))).toBe("202609");
    expect(claimSequenceKey("org_a", new Date("2026-08-15T12:00:00.000Z"))).toBe("claim_seq:202608:org_a");
    expect(claimSequenceKey("org_b", new Date("2026-09-01T00:00:00.000Z"))).toBe("claim_seq:202609:org_b");
  });

  it("allocateClaimNumber bumps the per-org monthly AppConfig key and formats the returned value", async () => {
    const { tx, calls } = fakeTx(["7"]);
    const number = await allocateClaimNumber(tx, "org_a", new Date("2026-08-29T10:00:00.000Z"));
    expect(number).toBe("CLM-202608-0007");
    expect(calls).toHaveLength(1);
    // The tagged-template call carries the key as a bound parameter.
    const params = calls[0].slice(1);
    expect(params).toContain("claim_seq:202608:org_a");
    const sql = (calls[0][0] as TemplateStringsArray).join("?");
    expect(sql).toMatch(/INSERT INTO "AppConfig"/);
    expect(sql).toMatch(/ON CONFLICT \("key"\) DO UPDATE/);
    expect(sql).toMatch(/RETURNING "value"/);
  });

  it("allocateSequenceNumber refuses an invalid counter value instead of minting garbage", async () => {
    const { tx } = fakeTx(["abc"]);
    await expect(allocateSequenceNumber(tx, "claim_seq:202608:org_a")).rejects.toThrow(/invalid value/);
    await expect(allocateSequenceNumber(tx, "")).rejects.toThrow(/non-empty/);
  });
});
