import { describe, expect, it } from "vitest";
import {
  factorAssignSchema,
  factorCreateSchema,
  factorUpdateSchema,
} from "@/lib/factoring/factor-vocabulary";

describe("ACC-5 factor wire boundary", () => {
  it("keeps zero distinct from null and accepts bounded percentage metadata", () => {
    const parsed = factorCreateSchema.parse({
      name: "Factor One",
      advanceRatePercent: 0,
      feePercent: 100,
      contractExpiresOn: null,
    });
    expect(parsed.advanceRatePercent).toBe(0);
    expect(parsed.feePercent).toBe(100);
    expect(parsed.contractExpiresOn).toBeNull();
  });

  it.each([-0.01, 100.01, Number.NaN, Number.POSITIVE_INFINITY])(
    "refuses an out-of-bounds or non-finite percentage: %s",
    (feePercent) => {
      expect(factorCreateSchema.safeParse({ name: "Factor", feePercent }).success).toBe(false);
    },
  );

  it("rejects impossible contract days and every client-supplied storage key", () => {
    expect(factorCreateSchema.safeParse({
      name: "Factor",
      contractExpiresOn: "2026-02-30",
    }).success).toBe(false);
    expect(factorCreateSchema.safeParse({
      name: "Factor",
      noaStampFileKey: "documents/factors/org_other/private.png",
    }).success).toBe(false);
    expect(factorUpdateSchema.safeParse({
      id: "factor_1",
      noaStampFileKey: "documents/factors/org_other/private.png",
    }).success).toBe(false);
  });

  it("keeps assignment payloads closed so payment/advance state cannot hitchhike", () => {
    expect(factorAssignSchema.safeParse({
      financialsId: "fin_1",
      factorId: "factor_1",
      advanced: true,
    }).success).toBe(false);
  });
});
