import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  mintTripLocationReceipt,
  TRIP_LOCATION_RECEIPT_TTL_MS,
  verifyTripLocationReceipt,
} from "./location-receipt";
import {
  MAX_TRIP_LOCATION_RECEIPT_LENGTH,
  MAX_TRIP_MAPBOX_ID_LENGTH,
} from "./location-search-contract";

const originalSecret = process.env.BETTER_AUTH_SECRET;
const NOW = new Date("2026-08-23T12:00:00.000Z");
const location = {
  name: "Irving, TX",
  address: "1215 East Airport Freeway, Irving, Texas 75062, United States",
  city: "Irving",
  state: "TX",
  postalCode: "75062",
  locationType: "address",
  latitude: 32.84,
  longitude: -96.95,
};

function mint(overrides: Partial<Parameters<typeof mintTripLocationReceipt>[0]> = {}) {
  return mintTripLocationReceipt({
    orgId: "org-a",
    userId: "user-a",
    mapboxId: "permanent-address-1",
    storage: "permanent",
    location,
    now: NOW,
    ...overrides,
  });
}

beforeEach(() => {
  process.env.BETTER_AUTH_SECRET = "test-signing-secret-at-least-sixteen";
});

afterEach(() => {
  if (originalSecret == null) delete process.env.BETTER_AUTH_SECRET;
  else process.env.BETTER_AUTH_SECRET = originalSecret;
});

describe("Trip location receipts", () => {
  it.each(["temporary", "permanent"] as const)(
    "binds signed %s facts to the exact org and user",
    (storage) => {
      const receipt = mint({ storage });
      expect(verifyTripLocationReceipt(
        receipt,
        { orgId: "org-a", userId: "user-a" },
        NOW
      )).toEqual({
        ok: true,
        location,
        mapboxId: "permanent-address-1",
        storage,
        expiresAt: NOW.getTime() + TRIP_LOCATION_RECEIPT_TTL_MS,
      });
      expect(verifyTripLocationReceipt(
        receipt,
        { orgId: "org-b", userId: "user-a" },
        NOW
      )).toEqual({ ok: false, reason: "scope_mismatch" });
      expect(verifyTripLocationReceipt(
        receipt,
        { orgId: "org-a", userId: "user-b" },
        NOW
      )).toEqual({ ok: false, reason: "scope_mismatch" });
    }
  );

  it("rejects tampering before trusting the payload", () => {
    const receipt = mint();
    const [payload, signature] = receipt.split(".");
    const tampered = `${payload}.${signature?.endsWith("a")
      ? `${signature.slice(0, -1)}b`
      : `${signature?.slice(0, -1)}a`}`;
    expect(verifyTripLocationReceipt(
      tampered,
      { orgId: "org-a", userId: "user-a" },
      NOW
    )).toEqual({ ok: false, reason: "tampered" });
  });

  it("signs and returns a full-length urn:mbxadr address id", () => {
    const mapboxId = `urn:mbxadr:${"a".repeat(MAX_TRIP_MAPBOX_ID_LENGTH - 11)}`;
    expect(mapboxId).toHaveLength(MAX_TRIP_MAPBOX_ID_LENGTH);
    const receipt = mint({ mapboxId });
    expect(verifyTripLocationReceipt(
      receipt,
      { orgId: "org-a", userId: "user-a" },
      NOW
    )).toMatchObject({ ok: true, mapboxId, storage: "permanent" });
  });

  // zod bounds count UTF-16 characters while the token is base64url over UTF-8
  // BYTES, so an ASCII-only measurement understates the worst case. A 3-byte
  // BMP character is the true maximum: surrogate pairs cost 4 bytes but spend
  // TWO schema characters, so they encode at 2 bytes per bounded character.
  it.each([
    ["ASCII", "a", "0"],
    ["3-byte BMP", "文", "零"],
  ])("keeps the wire bound above the largest mintable %s token", (_label, fill, digit) => {
    const orgId = fill.repeat(200);
    const userId = digit.repeat(200);
    const receipt = mint({
      orgId,
      userId,
      mapboxId: fill.repeat(MAX_TRIP_MAPBOX_ID_LENGTH),
      location: {
        name: fill.repeat(200),
        address: fill.repeat(500),
        city: fill.repeat(200),
        state: fill.repeat(80),
        postalCode: digit.repeat(40),
        locationType: fill.repeat(80),
        latitude: -12.345678,
        longitude: -123.456789,
      },
    });
    expect(receipt.length).toBeLessThanOrEqual(MAX_TRIP_LOCATION_RECEIPT_LENGTH);
    expect(verifyTripLocationReceipt(receipt, { orgId, userId }, NOW))
      .toMatchObject({ ok: true });
  });

  it("measures the multi-byte worst case as larger than the ASCII one", () => {
    const size = (fill: string) => mint({
      orgId: fill.repeat(200),
      userId: fill.repeat(200),
      mapboxId: fill.repeat(MAX_TRIP_MAPBOX_ID_LENGTH),
      location: {
        name: fill.repeat(200),
        address: fill.repeat(500),
        city: fill.repeat(200),
        state: fill.repeat(80),
        postalCode: fill.repeat(40),
        locationType: fill.repeat(80),
        latitude: -12.345678,
        longitude: -123.456789,
      },
    }).length;
    expect(size("a")).toBe(5_119);
    expect(size("文")).toBe(14_580);
    expect(size("文")).toBeLessThanOrEqual(MAX_TRIP_LOCATION_RECEIPT_LENGTH);
  });

  it("expires at the signed boundary", () => {
    const receipt = mint();
    expect(verifyTripLocationReceipt(
      receipt,
      { orgId: "org-a", userId: "user-a" },
      new Date(NOW.getTime() + TRIP_LOCATION_RECEIPT_TTL_MS)
    )).toEqual({ ok: false, reason: "expired" });
  });
});
