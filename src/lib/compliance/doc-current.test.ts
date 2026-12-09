import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { supersededOnFor } from "./doc-current";

describe("supersededOnFor — DISPLAY-ONLY supersession-day projection (A1, tree-1 follow-up X-1)", () => {
  it("null for the CURRENT version (supersededAt: null) — never a current-ness decision, only a date label", () => {
    expect(supersededOnFor({ supersededAt: null })).toBeNull();
  });

  it("the UTC day string for a superseded version", () => {
    expect(supersededOnFor({ supersededAt: new Date("2026-03-14T09:00:00.000Z") })).toBe("2026-03-14");
  });

  it("a supersession recorded at 23:59:59.999Z stays on THAT UTC day, never rolls to the next", () => {
    expect(supersededOnFor({ supersededAt: new Date("2026-03-14T23:59:59.999Z") })).toBe("2026-03-14");
  });
});
