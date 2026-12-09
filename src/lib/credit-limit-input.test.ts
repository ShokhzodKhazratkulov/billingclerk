import { describe, expect, it } from "vitest";
import { MoneyError } from "./money";
import {
  creditLimitCentsFromInput,
  creditLimitInputFromCents,
} from "./credit-limit-input";

describe("ACC-10 credit-limit form boundary", () => {
  it("converts plain dollars once and preserves null versus zero", () => {
    expect(creditLimitCentsFromInput("")).toBeNull();
    expect(creditLimitCentsFromInput("0")).toBe(0);
    expect(creditLimitCentsFromInput("25000.25")).toBe(2_500_025);
    expect(creditLimitInputFromCents(2_500_025)).toBe("25000.25");
  });

  it.each(["abc", "$25,000", "25,000", "1.999", "-1"])(
    "rejects unreadable or formatted input %s",
    (value) => expect(() => creditLimitCentsFromInput(value)).toThrow(MoneyError),
  );
});
