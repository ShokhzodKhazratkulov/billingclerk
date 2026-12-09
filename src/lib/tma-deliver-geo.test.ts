/**
 * Contract for the OPTIONAL delivery geo-stamp added in Phase 1.
 *
 * The load-bearing property: geo is optional in BOTH directions. A driver whose
 * client predates LocationManager (8.0), or who denies the permission, must
 * still be able to mark a load delivered. A supplied fix must still be bounded,
 * so a garbage coordinate is a clean 400 at the edge rather than a stored bogus
 * stamp on the dispatcher timeline.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tmaDeliverSchema, tmaStartSchema } from "@/lib/validation";

describe("tmaDeliverSchema", () => {
  it("accepts a bare loadId — delivery never requires a location", () => {
    const parsed = tmaDeliverSchema.safeParse({ loadId: "load_1" });
    expect(parsed.success).toBe(true);
  });

  it("accepts explicit nulls, the shape a denied permission produces", () => {
    const parsed = tmaDeliverSchema.safeParse({
      loadId: "load_1",
      lat: null,
      lng: null,
      accuracy: null,
    });
    expect(parsed.success).toBe(true);
  });

  it("accepts a full WGS-84 fix", () => {
    const parsed = tmaDeliverSchema.safeParse({
      loadId: "load_1",
      lat: 33.749,
      lng: -84.388,
      accuracy: 12.5,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.lat).toBeCloseTo(33.749);
      expect(parsed.data.lng).toBeCloseTo(-84.388);
    }
  });

  it("rejects out-of-range coordinates rather than storing them", () => {
    expect(tmaDeliverSchema.safeParse({ loadId: "l", lat: 91, lng: 0 }).success).toBe(false);
    expect(tmaDeliverSchema.safeParse({ loadId: "l", lat: -91, lng: 0 }).success).toBe(false);
    expect(tmaDeliverSchema.safeParse({ loadId: "l", lat: 0, lng: 181 }).success).toBe(false);
    expect(tmaDeliverSchema.safeParse({ loadId: "l", lat: 0, lng: -181 }).success).toBe(false);
  });

  it("rejects a nonsensical accuracy radius", () => {
    expect(
      tmaDeliverSchema.safeParse({ loadId: "l", lat: 0, lng: 0, accuracy: -1 }).success
    ).toBe(false);
    expect(
      tmaDeliverSchema.safeParse({ loadId: "l", lat: 0, lng: 0, accuracy: 10_001 }).success
    ).toBe(false);
  });

  it("still requires a loadId", () => {
    expect(tmaDeliverSchema.safeParse({ lat: 0, lng: 0 }).success).toBe(false);
    expect(tmaDeliverSchema.safeParse({ loadId: "" }).success).toBe(false);
  });
});

describe("tmaStartSchema", () => {
  it("does NOT inherit the deliver geo fields", () => {
    // start previously aliased tmaDeliverSchema. Adding geo to deliver would
    // have silently widened the start contract too; keep them independent.
    const parsed = tmaStartSchema.safeParse({ loadId: "load_1" });
    expect(parsed.success).toBe(true);
    expect(parsed.success && "lat" in parsed.data).toBe(false);
  });
});

describe("deliver route geo wiring", () => {
  const source = readFileSync(
    join(process.cwd(), "src/app/api/tma/deliver/route.ts"),
    "utf8"
  );

  it("records the fix as a check-in breadcrumb rather than a second shape", () => {
    expect(source).toContain("createLoadCheckin");
    expect(source).toContain("Delivery location");
  });

  it("writes the breadcrumb only when a fix is actually present", () => {
    expect(source).toContain('typeof parsed.lat === "number"');
    expect(source).toContain('typeof parsed.lng === "number"');
  });

  it("stamps the status flip before the optional breadcrumb", () => {
    // Ordering matters: the delivery is the contract, the geo-stamp is a
    // nicety. If the breadcrumb ever preceded the guarded updateMany, a
    // location failure could strand a load that should have been delivered.
    // Anchor on the CALL (`await createLoadCheckin(`), not the bare identifier,
    // which also matches the import line at the top of the file.
    const conflictGuard = source.indexOf("res.count === 0");
    const breadcrumbCall = source.indexOf("await createLoadCheckin(");
    expect(conflictGuard).toBeGreaterThan(-1);
    expect(breadcrumbCall).toBeGreaterThan(-1);
    expect(conflictGuard).toBeLessThan(breadcrumbCall);
  });

  it("audits whether the delivery carried a location", () => {
    expect(source).toContain("geoStamped");
  });
});
