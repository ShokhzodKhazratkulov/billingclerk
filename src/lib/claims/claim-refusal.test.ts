import { describe, expect, it } from "vitest";
import { CLAIM_REFUSAL_CODES } from "./claim-kinds";
import { REFUSAL_STATUS, refusalCodesWithoutStatus, refusalResponse, refuse } from "./claim-refusal";

/** §8.17 — every declared refusal code has a status (exhaustiveness, not a default). */
describe("claim-refusal — REFUSAL_STATUS is total over CLAIM_REFUSAL_CODES", () => {
  it("has an integer 4xx status for every code, and no code is missing", () => {
    expect(refusalCodesWithoutStatus()).toEqual([]);
    for (const code of CLAIM_REFUSAL_CODES) {
      const status = REFUSAL_STATUS[code];
      expect(Number.isInteger(status), code).toBe(true);
      expect(status, code).toBeGreaterThanOrEqual(400);
      expect(status, code).toBeLessThan(500);
    }
    expect(Object.keys(REFUSAL_STATUS).sort()).toEqual([...CLAIM_REFUSAL_CODES].sort());
  });

  it("refuse() carries the table status by default and an explicit override for the dual-meaning code", async () => {
    const r = refuse("stale-version", { currentVersion: 3 });
    expect(r).toEqual({ ok: false, refusal: { code: "stale-version", status: 409, detail: { currentVersion: 3 } } });
    const res = refusalResponse(r.refusal);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "stale-version", currentVersion: 3 });
    const link = refuse("inspection-not-found", { reason: "claim-cites-no-inspection" }, 422);
    expect(link.refusal.status).toBe(422);
    expect(refuse("inspection-not-found").refusal.status).toBe(404);
  });
});
