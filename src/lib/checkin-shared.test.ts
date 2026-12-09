import { describe, expect, it } from "vitest";
import { checkinDisplay, checkinMapsUrl } from "./checkin-shared";

describe("checkinMapsUrl", () => {
  it("builds a map link when both GPS coordinates exist", () => {
    expect(checkinMapsUrl({ lat: 0, lng: -73.25 })).toBe(
      "https://maps.google.com/?q=0,-73.25"
    );
  });

  it.each([
    { lat: null, lng: null },
    { lat: 40, lng: null },
    { lat: null, lng: -73 },
  ])("does not build a link for nullable or partial coordinates", (checkin) => {
    expect(checkinMapsUrl(checkin)).toBeNull();
  });
});

describe("checkinDisplay", () => {
  it("identifies a phone check-in, preserves its note, and omits Maps", () => {
    expect(checkinDisplay({ source: "phone", note: "Driver called from receiver", lat: null, lng: null })).toEqual({
      isPhone: true,
      note: "Driver called from receiver",
      mapsUrl: null,
    });
  });

  it("normalizes whitespace-only notes", () => {
    expect(checkinDisplay({ source: "gps", note: "   ", lat: 40, lng: -73 })).toEqual({
      isPhone: false,
      note: null,
      mapsUrl: "https://maps.google.com/?q=40,-73",
    });
  });
});
