import { describe, expect, it } from "vitest";
import { resolveTemplateConfig } from "./report-template-apply";
import type { ReportFilters } from "./report-fields";

const DRIVERS = [{ id: "drv-1" }, { id: "drv-2" }];

describe("resolveTemplateConfig", () => {
  it("resolves a full summary config: fields, filters, dims, live driver", () => {
    const r = resolveTemplateConfig(
      {
        fields: ["loadNumber", "rate", "broker"],
        filters: { deliveredFrom: "2026-07-01", deliveredTo: "2026-07-31", driverId: "drv-1", status: ["Delivered"] },
        groupBy: ["driver", "month"],
      },
      DRIVERS
    );
    expect(r.keys).toEqual(["loadNumber", "rate", "broker"]); // input order preserved (page re-orders via selectedInOrder)
    expect(r.filterState.driverId).toBe("drv-1");
    expect(r.filterState.deliveredFrom).toBe("2026-07-01");
    expect(r.wire).toEqual({
      createdFrom: undefined, createdTo: undefined,
      deliveredFrom: "2026-07-01", deliveredTo: "2026-07-31",
      status: ["Delivered"], invoiceStatus: undefined, driverId: "drv-1",
    });
    expect(r.dims).toEqual(["driver", "month"]);
    expect(r.driverCleared).toBe(false);
  });

  it("drops unknown/stale field keys instead of sending them to the run", () => {
    const r = resolveTemplateConfig(
      { fields: ["loadNumber", "removedField", "rate"], filters: {} },
      DRIVERS
    );
    expect(r.keys).toEqual(["loadNumber", "rate"]);
  });

  it("clears a driverId whose driver no longer exists (and says so)", () => {
    const r = resolveTemplateConfig(
      { fields: ["loadNumber"], filters: { driverId: "drv-deleted" } },
      DRIVERS
    );
    expect(r.filterState.driverId).toBe("");
    expect(r.wire.driverId).toBeUndefined();
    expect(r.driverCleared).toBe(true);
  });

  it("whitelists groupBy dims — junk dims never reach the run request", () => {
    const r = resolveTemplateConfig(
      { fields: ["loadNumber"], filters: {}, groupBy: ["month", "not-a-dim", "driver"] },
      DRIVERS
    );
    expect(r.dims).toEqual(["month", "driver"]);
  });

  it("dedupes and caps dims at 2 — a hand-edited row degrades to a valid request, never a 400 after 'running…'", () => {
    expect(
      resolveTemplateConfig({ fields: ["loadNumber"], filters: {}, groupBy: ["month", "month"] }, DRIVERS).dims
    ).toEqual(["month"]);
    expect(
      resolveTemplateConfig(
        { fields: ["loadNumber"], filters: {}, groupBy: ["month", "driver", "customer"] },
        DRIVERS
      ).dims
    ).toEqual(["month", "driver"]);
  });

  it("row-level template (no groupBy) resolves to zero dims", () => {
    const r = resolveTemplateConfig({ fields: ["loadNumber"], filters: {} }, DRIVERS);
    expect(r.dims).toEqual([]);
  });

  it("survives a malformed stored config (null / non-object)", () => {
    for (const cfg of [null, undefined, "junk" as unknown as { fields: string[]; filters: ReportFilters }]) {
      const r = resolveTemplateConfig(cfg, DRIVERS);
      expect(r.keys).toEqual([]);
      expect(r.dims).toEqual([]);
      expect(r.driverCleared).toBe(false);
    }
  });

  it("empty filter strings become undefined on the wire (never a blank date bound)", () => {
    const r = resolveTemplateConfig(
      { fields: ["loadNumber"], filters: { createdFrom: "", status: [] } as ReportFilters },
      DRIVERS
    );
    expect(r.wire.createdFrom).toBeUndefined();
    expect(r.wire.status).toBeUndefined();
  });
});
