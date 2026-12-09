import { describe, expect, it } from "vitest";
import {
  adaptPersistedJson,
  persistedStateKey,
  readPersistedState,
  writePersistedState,
} from "./persist";
import type { StorageLike } from "./types";

/**
 * Persistence-compat fixtures (ANTD-MIGRATION-PLAN §BD-9): the exact JSON
 * shape `@/components/kit/data-table-persist.ts` writes today for the two P1
 * pilot consumers — /jobs (persistKey="jobs") and the compliance
 * expiring-documents table (persistKey="compliance-expiring"). A returning
 * user's ALREADY-SAVED localStorage entry must yield the identical hidden
 * columns + sort order out of v2 with zero migration step.
 */

function fakeStorage(seed: Record<string, string> = {}): StorageLike & { data: Record<string, string> } {
  const data = { ...seed };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

describe("DataTable v2 persistence — key format", () => {
  it("uses the SAME bc.table.<key> format as v1", () => {
    expect(persistedStateKey("jobs")).toBe("bc.table.jobs");
    expect(persistedStateKey("compliance-expiring")).toBe("bc.table.compliance-expiring");
  });
});

describe("DataTable v2 persistence — compat fixture: /jobs", () => {
  // Captured shape: sorted by updatedAt desc (the page's own initialSort),
  // with the "Last error" column hidden by a returning user.
  const JOBS_V1_JSON = JSON.stringify({
    sorting: [{ id: "updatedAt", desc: true }],
    columnVisibility: { lastError: false },
  });

  it("readPersistedState yields the identical sort + hidden columns v1 stored", () => {
    const storage = fakeStorage({ "bc.table.jobs": JOBS_V1_JSON });
    const result = readPersistedState("jobs", storage);
    expect(result).toEqual({
      sorting: [{ id: "updatedAt", desc: true }],
      columnVisibility: { lastError: false },
    });
  });

  it("adaptPersistedJson alone reproduces the same shape", () => {
    expect(adaptPersistedJson(JOBS_V1_JSON)).toEqual({
      sorting: [{ id: "updatedAt", desc: true }],
      columnVisibility: { lastError: false },
    });
  });
});

describe("DataTable v2 persistence — compat fixture: compliance expiring-documents", () => {
  // Captured shape: sorted by daysLeft asc (the surface's own initialSort),
  // with "File" hidden and the (role-gated) "DOT package" column kept.
  const COMPLIANCE_V1_JSON = JSON.stringify({
    sorting: [{ id: "daysLeft", desc: false }],
    columnVisibility: { hasFile: false, dotPackage: true },
  });

  it("readPersistedState yields the identical sort + hidden columns v1 stored", () => {
    const storage = fakeStorage({ "bc.table.compliance-expiring": COMPLIANCE_V1_JSON });
    const result = readPersistedState("compliance-expiring", storage);
    expect(result).toEqual({
      sorting: [{ id: "daysLeft", desc: false }],
      columnVisibility: { hasFile: false, dotPackage: true },
    });
  });

  it("a DIFFERENT persistKey's storage entry does not leak in", () => {
    const storage = fakeStorage({ "bc.table.compliance-expiring": COMPLIANCE_V1_JSON });
    expect(readPersistedState("jobs", storage)).toBeNull();
  });
});

describe("DataTable v2 persistence — multi-sort fixture", () => {
  it("preserves sort PRIORITY ORDER (array order = priority) for a 2-key sort", () => {
    const raw = JSON.stringify({
      sorting: [
        { id: "daysLeft", desc: false },
        { id: "driverName", desc: true },
      ],
      columnVisibility: {},
    });
    expect(adaptPersistedJson(raw)?.sorting).toEqual([
      { id: "daysLeft", desc: false },
      { id: "driverName", desc: true },
    ]);
  });
});

describe("DataTable v2 persistence — defensive parsing (at least as permissive as v1)", () => {
  it("null/missing raw value -> null", () => {
    expect(adaptPersistedJson(null)).toBeNull();
    expect(readPersistedState("jobs", fakeStorage())).toBeNull();
  });

  it("no persistKey -> null even with a populated storage", () => {
    expect(readPersistedState(undefined, fakeStorage({ "bc.table.jobs": "{}" }))).toBeNull();
  });

  it("corrupt JSON -> null (never throws)", () => {
    expect(adaptPersistedJson("{not json")).toBeNull();
  });

  it("non-array sorting -> empty array, non-object columnVisibility -> {}", () => {
    const raw = JSON.stringify({ sorting: "nope", columnVisibility: 42 });
    expect(adaptPersistedJson(raw)).toEqual({ sorting: [], columnVisibility: {} });
  });

  it("a malformed individual sort entry is dropped, valid siblings survive", () => {
    const raw = JSON.stringify({
      sorting: [{ id: "updatedAt", desc: true }, { id: 5, desc: "yes" }, null, "garbage"],
      columnVisibility: {},
    });
    expect(adaptPersistedJson(raw)?.sorting).toEqual([{ id: "updatedAt", desc: true }]);
  });

  it("entirely empty object payload -> empty sorting + empty visibility, not null", () => {
    expect(adaptPersistedJson("{}")).toEqual({ sorting: [], columnVisibility: {} });
  });
});

describe("DataTable v2 persistence — write path round-trips through the SAME shape", () => {
  it("preserves density alongside existing column and sort preferences", () => {
    const storage = fakeStorage();
    const state = { sorting: [{ id: "rate", desc: true }], columnVisibility: { origin: false }, density: "compact" as const };
    writePersistedState("dispatch-workspace", state, storage);
    expect(readPersistedState("dispatch-workspace", storage)).toEqual(state);
  });

  it("ignores an unsupported density without losing old preferences", () => {
    expect(adaptPersistedJson(JSON.stringify({ sorting: [{ id: "rate", desc: true }], columnVisibility: { origin: false }, density: "tiny" })))
      .toEqual({ sorting: [{ id: "rate", desc: true }], columnVisibility: { origin: false } });
  });

  it("writePersistedState -> readPersistedState is the identity for a valid state", () => {
    const storage = fakeStorage();
    const state = { sorting: [{ id: "updatedAt", desc: true }], columnVisibility: { lastError: false } };
    writePersistedState("jobs", state, storage);
    expect(storage.data["bc.table.jobs"]).toBe(JSON.stringify(state));
    expect(readPersistedState("jobs", storage)).toEqual(state);
  });

  it("a storage that throws on setItem (quota/private mode) does not throw", () => {
    const throwing: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(() => writePersistedState("jobs", { sorting: [], columnVisibility: {} }, throwing)).not.toThrow();
  });

  it("no storage available (SSR-shaped call with undefined) is a silent no-op", () => {
    // resolveStorage falls back to window.localStorage, which is undefined
    // in this repo's node-env vitest — exercises the same guard v1 has for SSR.
    expect(() => writePersistedState("jobs", { sorting: [], columnVisibility: {} })).not.toThrow();
    expect(readPersistedState("jobs")).toBeNull();
  });
});
