import { describe, expect, it } from "vitest";
import { fleetDocsAttentionByUnit } from "./read";
import type { ExpiringDocumentRow } from "@/lib/compliance-shared";

const row = (subjectType: string, subjectId: string, daysLeft: number): ExpiringDocumentRow => ({
  subjectType, subjectId, subjectName: "x", category: "Registration", docClass: "Document", docId: "d", versionId: "v",
  expirationDate: "2026-09-07", daysLeft, hasFile: true, leadDays: 30, due: true,
});

describe("fleetDocsAttentionByUnit — the pure fold over the ONE expiring reader", () => {
  it("counts due vs expired per unit and ignores driver/org rows", () => {
    const out = fleetDocsAttentionByUnit([
      row("Truck", "t1", 5), row("Truck", "t1", -2), row("Trailer", "tr1", 0), row("Driver", "d1", -9), row("Org", "", 3),
    ]);
    expect(out).toEqual({ "Truck:t1": { due: 1, expired: 1 }, "Trailer:tr1": { due: 1, expired: 0 } });
  });
  it("returns an empty map for no rows", () => {
    expect(fleetDocsAttentionByUnit([])).toEqual({});
  });
});
