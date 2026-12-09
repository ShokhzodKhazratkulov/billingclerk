import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { geocodeLoadEndpoints, loadOriginDestinationChanged } from "./geocode-load";

/**
 * geocode-load.ts unit tests. The transport is stubbed at fetch, mirroring
 * lib/mileage/mileage.test.ts's pattern — these pin the refusal contract
 * (bare city stays refused, never guessed), the tri-state contract
 * (transport failure is "failed", NEVER "refused" — the schedule layer must
 * be able to tell them apart so an outage cannot erase good coordinates),
 * and the pure update-only-on-change predicate.
 */
describe("geocodeLoadEndpoints", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const geocodeOk = (lng: number, lat: number, state: string) => ({
    ok: true,
    json: async () => [
      { lat: String(lat), lon: String(lng), addresstype: "city", address: { "ISO3166-2-lvl4": `US-${state}` } },
    ],
  });

  it("resolves both endpoints when both carry a state token", async () => {
    fetchMock
      .mockResolvedValueOnce(geocodeOk(-87.6244, 41.8756, "IL")) // Chicago
      .mockResolvedValueOnce(geocodeOk(-83.0458, 42.3316, "MI")); // Detroit

    const result = await geocodeLoadEndpoints("Chicago, IL", "Detroit, MI");
    expect(result.origin).toEqual({ status: "resolved", lat: 41.8756, lng: -87.6244 });
    expect(result.dest).toEqual({ status: "resolved", lat: 42.3316, lng: -83.0458 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  // REGRESSION-PIN of the lib/mileage contract: a lane calculator refusing to
  // guess "which Springfield" is well-tested there; this pins that
  // geocode-load.ts inherits the SAME refusal via isGeocodablePlace rather
  // than reimplementing (or forgetting) the state-token rule.
  it("refuses a bare city with no state token — refused, never guessed", async () => {
    fetchMock.mockResolvedValueOnce(geocodeOk(-83.0458, 42.3316, "MI")); // Detroit
    const result = await geocodeLoadEndpoints("Springfield", "Detroit, MI");
    expect(result.origin).toEqual({ status: "refused" });
    expect(result.dest.status).toBe("resolved");
    // Exactly one network call — the bare "Springfield" origin was refused
    // before ever reaching fetch; only the geocodable destination hit it.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // Review F2 pin, measured on the real mobile fixtures: a full street
  // address with a trailing ZIP fails the state-token gate ("...PA 17545"
  // does not end in ", pa"), so it must come out REFUSED — which is exactly
  // why callers pass the CITY column first and the address only as fallback.
  it("refuses a street address with a trailing ZIP (why callers are city-first)", async () => {
    const result = await geocodeLoadEndpoints(
      "1190 Lancaster Road, Manheim, PA 17545",
      "2150 Capital Boulevard, Raleigh, NC 27604"
    );
    expect(result.origin).toEqual({ status: "refused" });
    expect(result.dest).toEqual({ status: "refused" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("resolves one endpoint independently when the other is unresolvable — not lane-shaped", async () => {
    fetchMock.mockResolvedValueOnce(geocodeOk(-83.0458, 42.3316, "MI")); // Detroit only
    const result = await geocodeLoadEndpoints("Nowhere", "Detroit, MI");
    expect(result.origin).toEqual({ status: "refused" });
    expect(result.dest).toEqual({ status: "resolved", lat: 42.3316, lng: -83.0458 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses both endpoints without a state token, no network calls made", async () => {
    const result = await geocodeLoadEndpoints("Somewhere", "Nowhere");
    expect(result).toEqual({ origin: { status: "refused" }, dest: { status: "refused" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats absent origin/destination as refused rather than throwing", async () => {
    await expect(geocodeLoadEndpoints(null, undefined)).resolves.toEqual({
      origin: { status: "refused" },
      dest: { status: "refused" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // TRI-STATE CONTRACT (review F1): a transport problem is "failed", NOT
  // "refused". The schedule layer writes null on refused (authoritative) but
  // OMITS the columns on failed — collapsing these would let a Nominatim
  // hiccup erase previously-good stored coordinates.
  it("reports a provider error/outage as failed — distinct from refused — without throwing", async () => {
    fetchMock
      .mockRejectedValueOnce(new Error("ECONNRESET"))
      .mockResolvedValueOnce(geocodeOk(-83.0458, 42.3316, "MI"));

    const result = await geocodeLoadEndpoints("Chicago, IL", "Detroit, MI");
    expect(result.origin).toEqual({ status: "failed" });
    expect(result.dest.status).toBe("resolved");
  });

  it("reports a non-2xx response (429/503) as failed, not refused", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: false, json: async () => [] })
      .mockResolvedValueOnce(geocodeOk(-83.0458, 42.3316, "MI"));

    const result = await geocodeLoadEndpoints("Chicago, IL", "Detroit, MI");
    expect(result.origin).toEqual({ status: "failed" });
    expect(result.dest.status).toBe("resolved");
  });

  it("reports a wrong-state mismatch (the famous-Springfield trap) as refused", async () => {
    // Asked for Springfield, MA; Nominatim's importance ranking hands back IL.
    fetchMock
      .mockResolvedValueOnce(geocodeOk(-89.65, 39.78, "IL"))
      .mockResolvedValueOnce(geocodeOk(-83.0458, 42.3316, "MI"));
    const result = await geocodeLoadEndpoints("Springfield, MA", "Detroit, MI");
    expect(result.origin).toEqual({ status: "refused" });
    expect(result.dest.status).toBe("resolved");
  });
});

describe("loadOriginDestinationChanged", () => {
  const before = {
    origin: "Chicago, IL",
    destination: "Detroit, MI",
    originAddress: null,
    destinationAddress: "123 Main St",
  };

  it("is false when the patch carries none of the four fields (unrelated edit)", () => {
    expect(loadOriginDestinationChanged(before, { })).toBe(false);
    expect(loadOriginDestinationChanged(before, { origin: undefined })).toBe(false);
  });

  it("is false when every present field matches the stored value (a no-op re-save)", () => {
    expect(
      loadOriginDestinationChanged(before, {
        origin: "Chicago, IL",
        destinationAddress: "123 Main St",
      })
    ).toBe(false);
  });

  it("is true when origin text actually changes", () => {
    expect(loadOriginDestinationChanged(before, { origin: "Milwaukee, WI" })).toBe(true);
  });

  it("is true on an explicit clear (null) of a previously-set field", () => {
    expect(loadOriginDestinationChanged(before, { destinationAddress: null })).toBe(true);
  });

  it("is false when an explicit null matches an already-null stored field", () => {
    expect(loadOriginDestinationChanged(before, { originAddress: null })).toBe(false);
  });
});
