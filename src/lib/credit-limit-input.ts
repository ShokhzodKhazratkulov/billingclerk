import { MoneyError, toCentsStrict, toDollars } from "@/lib/money";

const PLAIN_DOLLARS = /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/;
const POSTGRES_INT_MAX = 2_147_483_647;

/** Human form dollars -> nullable integer cents. Blank explicitly clears. */
export function creditLimitCentsFromInput(raw: string): number | null {
  const value = raw.trim();
  if (value === "") return null;
  if (!PLAIN_DOLLARS.test(value)) {
    throw new MoneyError("Credit limit must be plain dollars with at most two decimals.");
  }
  const cents = Number(value) === 0 ? 0 : toCentsStrict(value);
  if (cents > POSTGRES_INT_MAX) {
    throw new MoneyError("Credit limit is too large.");
  }
  return cents;
}

export function creditLimitInputFromCents(cents: number | null): string {
  if (cents === null) return "";
  if (!Number.isInteger(cents) || cents < 0) {
    throw new MoneyError("Credit limit must be non-negative integer cents.");
  }
  return toDollars(cents).toFixed(2);
}
