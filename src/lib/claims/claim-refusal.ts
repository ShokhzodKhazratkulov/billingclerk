import { NextResponse } from "next/server";
import { CLAIM_REFUSAL_CODES, type ClaimRefusalCode } from "./claim-kinds";

/**
 * The typed refusal every claim writer RETURNS (never throws — a throw is
 * an infrastructure fault that becomes a 500; a refusal is a business
 * answer that becomes a 4xx). `REFUSAL_STATUS` is the single place a code
 * becomes an HTTP status (spec §6): `claim-refusal.test.ts` asserts every
 * `ClaimRefusalCode` has an entry, so a new code without a status is a red
 * test, never a silent `?? 400`.
 *
 * A writer may override the default status for ONE code that legitimately
 * means two things: `inspection-not-found` is a 404 when the client NAMED an
 * inspection that does not exist (createClaim) and a 422 when the claim
 * itself cites no inspection to link marks against (linkDamages). The code
 * list is fixed in claim-kinds.ts (§3, verbatim), so the status rides on the
 * refusal object rather than on a second code.
 */
export interface ClaimRefusal {
  code: ClaimRefusalCode;
  status: number;
  detail?: Record<string, unknown>;
}

export type ClaimResult<T> = { ok: true } & T | { ok: false; refusal: ClaimRefusal };

export const REFUSAL_STATUS: Record<ClaimRefusalCode, number> = {
  "not-found": 404,
  "load-not-found": 404,
  "inspection-not-found": 404,
  "inspection-not-on-load": 422,
  "inspection-voided": 409,
  "vehicle-mismatch": 422,
  "vehicle-required": 422,
  "customer-not-found": 404,
  "accident-not-found": 404,
  "accident-load-mismatch": 422,
  "damage-not-found": 404,
  "damage-not-on-inspection": 404,
  "phase-unsigned": 409,
  "already-linked": 409,
  "link-not-found": 404,
  "cost-not-found": 404,
  "cost-already-voided": 409,
  "not-editable": 409,
  "illegal-transition": 409,
  "approved-amount-required": 422,
  "stale-version": 409,
  "reason-required": 422,
  "inspection-cited-by-claim": 409,
  "damage-cited-by-claim": 409,
};

/** Build a refusal result. `status` overrides the table for the one
 *  dual-meaning code (see the header). */
export function refuse(
  code: ClaimRefusalCode,
  detail?: Record<string, unknown>,
  status: number = REFUSAL_STATUS[code]
): { ok: false; refusal: ClaimRefusal } {
  return { ok: false, refusal: { code, status, ...(detail ? { detail } : {}) } };
}

/** The wire shape: `{ error: <code>, ...detail }` with the refusal's status —
 *  the compliance routes' convention (compliance/documents/route.ts:36-53). */
export function refusalResponse(refusal: ClaimRefusal): NextResponse {
  return NextResponse.json({ error: refusal.code, ...refusal.detail }, { status: refusal.status });
}

/** Every declared code has a status (exhaustiveness, pinned by the test). */
export function refusalCodesWithoutStatus(): string[] {
  return CLAIM_REFUSAL_CODES.filter((code) => typeof REFUSAL_STATUS[code] !== "number");
}
