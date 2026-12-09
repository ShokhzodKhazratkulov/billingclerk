import { describe, expect, it } from "vitest";
import { ACCIDENT_REFUSAL_CODES } from "./vocabulary";
import {
  REFUSAL_STATUS,
  refusalCodesWithoutStatus,
} from "./refusal";

describe("accident refusals", () => {
  it("maps every declared refusal without a default branch", () => {
    expect(refusalCodesWithoutStatus()).toEqual([]);
    expect(Object.keys(REFUSAL_STATUS).sort()).toEqual(
      [...ACCIDENT_REFUSAL_CODES].sort()
    );
  });
});
