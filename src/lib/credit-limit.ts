/** Client/server-shared ACC-10 credit policy. Intentionally imports nothing. */
export const CREDIT_LIMIT_MODES = ["off", "warn", "block"] as const;
export type CreditLimitMode = (typeof CREDIT_LIMIT_MODES)[number];

export const CREDIT_LIMIT_MODE_KEY = "ar.creditLimitMode";

export interface CustomerCreditFacts {
  customerId: string;
  limitCents: number | null;
  exposureCents: number;
  mode: CreditLimitMode;
  asOf: string;
}

export interface CreditVerdictInput {
  limitCents: number | null;
  exposureCents: number;
  newLoadCents: number;
  mode: CreditLimitMode;
}

export interface CreditVerdict {
  verdict: "ok" | "warn" | "block";
  overByCents: number;
}

export type CustomerCreditDecision = CustomerCreditFacts & CreditVerdict;

function assertSafeCents(
  label: string,
  value: number,
  options: { allowNegative?: boolean } = {},
): void {
  if (!Number.isSafeInteger(value) || (!options.allowNegative && value < 0)) {
    throw new RangeError(`${label} must be safe integer cents`);
  }
}

export function parseCreditLimitMode(value: string | null | undefined): CreditLimitMode {
  return (CREDIT_LIMIT_MODES as readonly string[]).includes(value ?? "")
    ? value as CreditLimitMode
    : "warn";
}

export function creditVerdict(input: CreditVerdictInput): CreditVerdict {
  assertSafeCents("exposureCents", input.exposureCents, { allowNegative: true });
  assertSafeCents("newLoadCents", input.newLoadCents);
  if (input.limitCents !== null) assertSafeCents("limitCents", input.limitCents);
  if (!(CREDIT_LIMIT_MODES as readonly string[]).includes(input.mode)) {
    throw new RangeError("mode must be off, warn, or block");
  }

  if (input.mode === "off" || input.limitCents === null) {
    return { verdict: "ok", overByCents: 0 };
  }
  const projectedCents = input.exposureCents + input.newLoadCents;
  assertSafeCents("projectedCents", projectedCents, { allowNegative: true });
  const overByCents = Math.max(0, projectedCents - input.limitCents);
  if (overByCents === 0) return { verdict: "ok", overByCents: 0 };
  return {
    verdict: input.mode === "block" ? "block" : "warn",
    overByCents,
  };
}
