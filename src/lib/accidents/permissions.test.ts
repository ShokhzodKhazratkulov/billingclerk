import { describe, expect, it } from "vitest";
import {
  canAdjudicateAccidents,
  canExportAccidents,
  canSeedClaims,
  canViewAccidents,
  canWriteAccidents,
} from "./permissions";

describe("accident permission mirrors", () => {
  const rows = [
    ["owner", true, true, true, true, true],
    ["admin", true, true, true, true, true],
    ["dispatcher", true, true, false, false, true],
    ["accountant", true, false, false, true, false],
    ["readonly", true, false, false, false, false],
    ["driver", false, false, false, false, false],
    [undefined, false, false, false, false, false],
  ] as const;

  it.each(rows)(
    "%s => view=%s write=%s adjudicate=%s export=%s seed=%s",
    (role, view, write, adjudicate, exportable, seed) => {
      expect(canViewAccidents(role)).toBe(view);
      expect(canWriteAccidents(role)).toBe(write);
      expect(canAdjudicateAccidents(role)).toBe(adjudicate);
      expect(canExportAccidents(role)).toBe(exportable);
      expect(canSeedClaims(role)).toBe(seed);
    }
  );
});
