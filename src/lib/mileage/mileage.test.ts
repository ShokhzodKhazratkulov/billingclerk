import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { normalizePlaceKey, fetchLaneMiles, isGeocodableLane } from "./index";
import { toCentsStrict } from "@/lib/money";

/**
 * Lane mileage unit tests. The providers (Nominatim geocode + OSRM distance)
 * are stubbed at fetch — these pin the normalization contract (what shares a
 * cache row) and the fail-soft contract (every failure mode returns null, never
 * throws), because a throw here would break load creation.
 */
describe("normalizePlaceKey", () => {
  it("collapses spacing and case so one lane is one cache row", () => {
    const canonical = normalizePlaceKey("Chicago, IL");
    expect(normalizePlaceKey("  chicago , il ")).toBe(canonical);
    expect(normalizePlaceKey("Chicago,IL")).toBe(canonical);
    expect(normalizePlaceKey("CHICAGO, IL")).toBe(canonical);
  });

  it("strips a trailing country so domestic variants agree", () => {
    expect(normalizePlaceKey("Chicago, IL, USA")).toBe(normalizePlaceKey("Chicago, IL"));
    expect(normalizePlaceKey("Chicago, IL, United States")).toBe(normalizePlaceKey("Chicago, IL"));
  });

  it("treats blank and whitespace-only input as absent", () => {
    expect(normalizePlaceKey("")).toBeNull();
    expect(normalizePlaceKey("   ")).toBeNull();
    expect(normalizePlaceKey(null)).toBeNull();
    expect(normalizePlaceKey(undefined)).toBeNull();
  });

  it("keeps genuinely different lanes apart", () => {
    expect(normalizePlaceKey("Springfield, IL")).not.toBe(normalizePlaceKey("Springfield, MO"));
  });

  // Live data carries both "Jersey City, NJ" and "Jersey City NJ". Without the
  // comma they were separate cache keys AND failed isGeocodableLane's state
  // check — 49 distinct city strings were unresolvable for this reason alone.
  it("supplies the missing comma before a trailing state token", () => {
    expect(normalizePlaceKey("Jersey City NJ")).toBe(normalizePlaceKey("Jersey City, NJ"));
    expect(normalizePlaceKey("Cranberry TWP PA")).toBe(normalizePlaceKey("Cranberry Twp, PA"));
    expect(normalizePlaceKey("CLEVELAND OH")).toBe("cleveland,oh");
  });

  it("never mangles a bare two-word city into a fake state", () => {
    expect(normalizePlaceKey("new york")).toBe("new york");
    expect(normalizePlaceKey("saint louis")).toBe("saint louis");
    expect(normalizePlaceKey("springfield")).toBe("springfield");
  });
});

describe("isGeocodableLane", () => {
  // Miles feed per-mile driver deductions, so a confidently-wrong geocode is
  // worse than no geocode: Nominatim's limit=1 would resolve a bare
  // "Springfield" to the most FAMOUS Springfield, not the load's, and that
  // number would be cached forever and cross-tenant.
  it("accepts a lane where both ends carry a state token", () => {
    expect(isGeocodableLane("chicago,il", "detroit,mi")).toBe(true);
  });

  it("refuses a bare city rather than guessing which Springfield", () => {
    expect(isGeocodableLane("springfield", "detroit,mi")).toBe(false);
    expect(isGeocodableLane("chicago,il", "springfield")).toBe(false);
    expect(isGeocodableLane("springfield", "greenville")).toBe(false);
  });
});

describe("COD amount parsing (money boundary)", () => {
  // REGRESSION PIN: the COD reconcile dialog originally used toCents, which
  // returns 0 for garbage instead of throwing — an emptied input read as
  // "collected $0", zeroing a driver's cash deduction and auto-finalizing.
  // toCentsStrict is the function whose contract the dialog actually needs.
  it("toCentsStrict rejects the inputs that would silently zero a COD deduction", () => {
    expect(() => toCentsStrict("abc")).toThrow();
    expect(() => toCentsStrict("0")).toThrow();
    expect(() => toCentsStrict("-5")).toThrow();
    // A prefix-parse must not rescue a typo'd entry.
    expect(() => toCentsStrict("12-15-2026")).toThrow();
  });

  it("toCentsStrict accepts a real entered amount", () => {
    expect(toCentsStrict("1200.50")).toBe(120_050);
    expect(toCentsStrict("$1,200.50")).toBe(120_050);
  });
});

describe("fetchLaneMiles", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * Nominatim returns lat/lon as STRINGS — pin that we coerce them. `state` is
   * the ISO3166-2-lvl4 suffix the geocoder verifies against the requested token.
   */
  const geocodeOk = (lng: number, lat: number, state = "IL") => ({
    ok: true,
    json: async () => [
      { lat: String(lat), lon: String(lng), address: { "ISO3166-2-lvl4": `US-${state}` } },
    ],
  });
  const routeOk = (meters: number) => ({
    ok: true,
    json: async () => ({ code: "Ok", routes: [{ distance: meters }] }),
  });

  it("converts the provider's meters into whole miles", async () => {
    fetchMock
      .mockResolvedValueOnce(geocodeOk(-87.6244, 41.8756, "IL")) // Chicago
      .mockResolvedValueOnce(geocodeOk(-83.0458, 42.3316, "MI")) // Detroit
      .mockResolvedValueOnce(routeOk(453_218.3)); // measured live: ~281.6mi

    const result = await fetchLaneMiles("Chicago, IL", "Detroit, MI");
    expect(result).toMatchObject({ miles: 282, provider: "osrm+nominatim" });
  });

  it("identifies itself to Nominatim, whose policy requires a User-Agent", async () => {
    fetchMock
      .mockResolvedValueOnce(geocodeOk(-87.62, 41.87, "IL"))
      .mockResolvedValueOnce(geocodeOk(-83.04, 42.33, "MI"))
      .mockResolvedValueOnce(routeOk(453_218));
    await fetchLaneMiles("Chicago, IL", "Detroit, MI");
    const [, init] = fetchMock.mock.calls[0];
    expect(init?.headers?.["User-Agent"]).toMatch(/BillingClerk/);
  });

  it("rejects a hit in the WRONG state — the famous-Springfield trap", async () => {
    // "Springfield, MA" asked for; Nominatim ranks by importance and hands back
    // Springfield, IL. Accepting it would cache ~700 wrong miles cross-tenant
    // and feed them into per-mile driver deductions.
    fetchMock.mockResolvedValueOnce(geocodeOk(-89.65, 39.78, "IL"));
    await expect(fetchLaneMiles("Springfield, MA", "Detroit, MI")).resolves.toBeNull();
  });

  it("accepts a hit whose address block cannot confirm the state (no false refusals)", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => [{ lat: "41.87", lon: "-87.62" }] })
      .mockResolvedValueOnce(geocodeOk(-83.04, 42.33, "MI"))
      .mockResolvedValueOnce(routeOk(453_218));
    await expect(fetchLaneMiles("Chicago, IL", "Detroit, MI")).resolves.toMatchObject({ miles: 282 });
  });

  // LIVE INCIDENT REGRESSION: "New London CT" (no comma) was geocoded as raw
  // text, so the state-token regex found nothing, verification SKIPPED, and
  // Nominatim returned "New London Court, Las Vegas, Nevada" — a residential
  // street. That produced a 2519mi NJ→NV lane which sailed under the 6,000mi
  // cap and was written to 2 live loads. Two independent defenses now:
  it("verifies state from the NORMALIZED key, so a missing comma cannot skip the check", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [
        { lat: "36.228", lon: "-115.326", addresstype: "town", address: { "ISO3166-2-lvl4": "US-NV" } },
      ],
    });
    // Raw "New London CT" has no comma; normalization supplies it, so the CT
    // request is compared against the NV result and rejected.
    await expect(fetchLaneMiles("New London CT", "Somerville, NJ")).resolves.toBeNull();
  });

  it("rejects a street-level match — a lane endpoint must be a populated place", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [
        // Correct state, but it is a road ("New London Court"), not a town.
        { lat: "41.35", lon: "-72.09", addresstype: "road", address: { "ISO3166-2-lvl4": "US-CT" } },
      ],
    });
    await expect(fetchLaneMiles("New London, CT", "Somerville, NJ")).resolves.toBeNull();
  });

  it("returns null when a place cannot be geocoded", async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => [] });
    await expect(fetchLaneMiles("Nowhere At All", "Detroit, MI")).resolves.toBeNull();
  });

  it("returns null when OSRM cannot route the pair", async () => {
    fetchMock
      .mockResolvedValueOnce(geocodeOk(-87.62, 41.87, "IL"))
      .mockResolvedValueOnce(geocodeOk(-83.04, 42.33, "MI"))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ code: "NoRoute", routes: [] }) });
    await expect(fetchLaneMiles("Chicago, IL", "Detroit, MI")).resolves.toBeNull();
  });

  it("returns null on a provider error instead of throwing", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({}) });
    await expect(fetchLaneMiles("Chicago, IL", "Detroit, MI")).resolves.toBeNull();
  });

  it("returns null when the network throws — a load create must never fail on this", async () => {
    fetchMock.mockRejectedValueOnce(new Error("ECONNRESET"));
    await expect(fetchLaneMiles("Chicago, IL", "Detroit, MI")).resolves.toBeNull();
  });

  it("rejects an absurd distance rather than caching junk from a bad geocode", async () => {
    fetchMock
      .mockResolvedValueOnce(geocodeOk(-87.62, 41.87, "IL"))
      .mockResolvedValueOnce(geocodeOk(174.76, -36.85, "MI")) // wrong continent, right state token
      .mockResolvedValueOnce(routeOk(20_000_000)); // ~12,427mi
    await expect(fetchLaneMiles("Chicago, IL", "Detroit, MI")).resolves.toBeNull();
  });

  it("rejects a zero distance", async () => {
    fetchMock
      .mockResolvedValueOnce(geocodeOk(-87.62, 41.87, "IL"))
      .mockResolvedValueOnce(geocodeOk(-83.04, 42.33, "MI"))
      .mockResolvedValueOnce(routeOk(0));
    await expect(fetchLaneMiles("Chicago, IL", "Detroit, MI")).resolves.toBeNull();
  });
});
