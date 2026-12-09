import { describe, expect, it } from "vitest";
import { applySorting, ariaSortFor, sortPriority, toggleSorting } from "./sort";

describe("toggleSorting — single-click 3-way cycle (unsorted -> asc -> desc -> unsorted)", () => {
  it("first click on an unsorted column sorts ascending", () => {
    expect(toggleSorting([], "amount", false)).toEqual([{ id: "amount", desc: false }]);
  });
  it("second click flips to descending", () => {
    expect(toggleSorting([{ id: "amount", desc: false }], "amount", false)).toEqual([
      { id: "amount", desc: true },
    ]);
  });
  it("third click clears the sort", () => {
    expect(toggleSorting([{ id: "amount", desc: true }], "amount", false)).toEqual([]);
  });
  it("a non-multi click on a DIFFERENT column replaces the whole array", () => {
    expect(toggleSorting([{ id: "amount", desc: false }], "status", false)).toEqual([
      { id: "status", desc: false },
    ]);
  });
  it("honors a descending-first column without losing the removal cycle", () => {
    expect(toggleSorting([], "amount", false, true)).toEqual([
      { id: "amount", desc: true },
    ]);
    expect(
      toggleSorting([{ id: "amount", desc: true }], "amount", false, true)
    ).toEqual([{ id: "amount", desc: false }]);
    expect(
      toggleSorting([{ id: "amount", desc: false }], "amount", false, true)
    ).toEqual([]);
  });
});

describe("toggleSorting — shift-click multi-sort", () => {
  it("adds a second key at the END (lowest priority) without disturbing the first", () => {
    const start = [{ id: "daysLeft", desc: false }];
    expect(toggleSorting(start, "driverName", true)).toEqual([
      { id: "daysLeft", desc: false },
      { id: "driverName", desc: false },
    ]);
  });
  it("cycling an EXISTING multi-sort key updates it IN PLACE (priority order preserved)", () => {
    const start = [
      { id: "daysLeft", desc: false },
      { id: "driverName", desc: false },
    ];
    expect(toggleSorting(start, "daysLeft", true)).toEqual([
      { id: "daysLeft", desc: true },
      { id: "driverName", desc: false },
    ]);
  });
  it("clearing a multi-sort key removes just that entry, others keep their order", () => {
    const start = [
      { id: "daysLeft", desc: true },
      { id: "driverName", desc: false },
    ];
    expect(toggleSorting(start, "daysLeft", true)).toEqual([{ id: "driverName", desc: false }]);
  });
});

describe("ariaSortFor", () => {
  it("undefined for a non-sortable column", () => {
    expect(ariaSortFor([{ id: "a", desc: false }], "a", false)).toBeUndefined();
  });
  it("none for a sortable, unsorted column", () => {
    expect(ariaSortFor([], "a", true)).toBe("none");
  });
  it("ascending / descending map from desc:false/true", () => {
    expect(ariaSortFor([{ id: "a", desc: false }], "a", true)).toBe("ascending");
    expect(ariaSortFor([{ id: "a", desc: true }], "a", true)).toBe("descending");
  });
});

describe("sortPriority — 1-based badge index", () => {
  it("null when unsorted", () => {
    expect(sortPriority([], "a")).toBeNull();
  });
  it("1 for the primary key, 2 for the secondary", () => {
    const sorting = [
      { id: "a", desc: false },
      { id: "b", desc: true },
    ];
    expect(sortPriority(sorting, "a")).toBe(1);
    expect(sortPriority(sorting, "b")).toBe(2);
  });
});

interface Row {
  id: string;
  amount: number;
  name: string;
  due: Date | null;
}

const ROWS: Row[] = [
  { id: "1", amount: 300, name: "Bravo", due: new Date("2026-01-05") },
  { id: "2", amount: 100, name: "alpha", due: null },
  { id: "3", amount: 300, name: "alpha", due: new Date("2026-01-01") },
];

function getValue(row: Row, columnId: string): unknown {
  return (row as unknown as Record<string, unknown>)[columnId];
}

describe("applySorting", () => {
  it("no sort keys -> data returned unchanged, in the same order", () => {
    const out = applySorting(ROWS, [], getValue);
    expect(out).toEqual(ROWS);
  });

  it("a non-empty sort never mutates the caller's array (returns a copy)", () => {
    const original = ROWS.slice();
    const out = applySorting(ROWS, [{ id: "amount", desc: false }], getValue);
    expect(ROWS).toEqual(original); // caller's array untouched
    expect(out).not.toBe(ROWS);
  });

  it("single numeric key ascending", () => {
    const out = applySorting(ROWS, [{ id: "amount", desc: false }], getValue);
    expect(out.map((r) => r.id)).toEqual(["2", "1", "3"]);
  });

  it("single numeric key descending", () => {
    const out = applySorting(ROWS, [{ id: "amount", desc: true }], getValue);
    expect(out.map((r) => r.id)).toEqual(["1", "3", "2"]);
  });

  it("string comparator is case-insensitive-ish via localeCompare ('alpha' < 'Bravo')", () => {
    const out = applySorting(ROWS, [{ id: "name", desc: false }], getValue);
    expect(out[0].name.toLowerCase()).toBe("alpha");
  });

  it("multi-key: amount asc THEN name asc breaks the amount=300 tie", () => {
    const out = applySorting(ROWS, [
      { id: "amount", desc: false },
      { id: "name", desc: false },
    ], getValue);
    expect(out.map((r) => r.id)).toEqual(["2", "3", "1"]);
  });

  it("null values sort first (never crash on a null date)", () => {
    const out = applySorting(ROWS, [{ id: "due", desc: false }], getValue);
    expect(out[0].id).toBe("2"); // due: null
  });

  it("a custom comparator for a column id overrides the generic value comparator", () => {
    const out = applySorting(ROWS, [{ id: "amount", desc: false }], getValue, {
      amount: (a, b) => a.id.localeCompare(b.id) * -1, // reverse-id order instead of amount
    });
    expect(out.map((r) => r.id)).toEqual(["3", "2", "1"]);
  });
});
