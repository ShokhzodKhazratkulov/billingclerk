import { NextResponse } from "next/server";
import {
  ACCIDENT_REFUSAL_CODES,
  type AccidentRefusalCode,
} from "./vocabulary";

export interface AccidentRefusal {
  code: AccidentRefusalCode;
  status: number;
  detail?: Record<string, unknown>;
}

export type AccidentResult<T> =
  | ({ ok: true } & T)
  | { ok: false; refusal: AccidentRefusal };

export const REFUSAL_STATUS: Record<AccidentRefusalCode, number> = {
  "not-found": 404,
  archived: 409,
  "not-archived": 409,
  "stale-version": 409,
  "accident-year-immutable": 409,
  "driver-not-found": 404,
  "truck-not-found": 404,
  "trailer-not-found": 404,
  "trip-not-found": 404,
  "load-not-found": 404,
  "idempotency-conflict": 409,
  "driver-name-required": 422,
  "accident-location-required": 422,
  "drug-test-required-by-rule": 422,
  "drug-test-driver-ineligible": 422,
  "condition-contradicts-counts": 422,
  "accident-has-live-claims": 409,
  "load-required": 422,
  "no-delivery-damages": 409,
};

export function refuse(
  code: AccidentRefusalCode,
  detail?: Record<string, unknown>
): { ok: false; refusal: AccidentRefusal } {
  return {
    ok: false,
    refusal: {
      code,
      status: REFUSAL_STATUS[code],
      ...(detail ? { detail } : {}),
    },
  };
}

export function refusalResponse(refusal: AccidentRefusal): NextResponse {
  return NextResponse.json(
    { error: refusal.code, ...refusal.detail },
    { status: refusal.status }
  );
}

export function refusalCodesWithoutStatus(): string[] {
  return ACCIDENT_REFUSAL_CODES.filter(
    (code) => typeof REFUSAL_STATUS[code] !== "number"
  );
}
