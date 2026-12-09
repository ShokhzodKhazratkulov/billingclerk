/**
 * The body-type recognizer, against a corpus of REAL `vehicleInfo` strings.
 *
 * Owner ruling (2026-08-15): recognize the silhouette from `vehicleInfo`, do
 * not offer the driver a picker, and never let an unknown string quietly assert
 * a body type it guessed.
 *
 * The anchor case is evidence, not invention: a real Ship.Cars bill of lading
 * for load 16117222 draws a **2008 Ford Super Duty F-450 DRW XL** — a dually
 * pickup with a bed and a crew cab — as a four-door sedan, across all five
 * views, on the document a claims adjuster reads. That happened because the
 * recognizer read `vehicleType` (null on that load) and never looked at
 * `vehicleInfo`.
 */
import { describe, expect, it } from "vitest";
import {
  frameBodyTypeFor,
  recognizeFrameBodyType,
} from "./vehicle-frames-paths";

describe("recognizeFrameBodyType — the corpus", () => {
  it("recognizes the F-450 that shipped as a sedan", () => {
    const result = recognizeFrameBodyType(null, "2008 Ford Super Duty F-450 DRW XL");
    expect(result.bodyType).toBe("pickup");
    expect(result.recognized).toBe(true);
  });

  it.each([
    ["2021 Ford F-150 XLT", "pickup"],
    ["2019 Chevrolet Silverado 1500", "pickup"],
    ["2020 RAM 2500 Laramie", "pickup"],
    ["2018 Toyota Tacoma TRD", "pickup"],
    ["2022 GMC Sierra 3500 Denali", "pickup"],
    ["2017 Honda Ridgeline RTL", "pickup"],
    ["2023 Ford Transit 250 Cargo", "van"],
    ["2016 Mercedes-Benz Sprinter 2500", "van"],
    ["2019 Honda Odyssey EX-L", "van"],
    ["2015 Dodge Grand Caravan SXT", "van"],
    ["2020 Chevrolet Tahoe LT", "suv"],
    ["2021 Jeep Grand Cherokee Limited", "suv"],
    ["2018 Toyota 4Runner SR5", "suv"],
    ["2022 Hyundai Palisade SEL", "suv"],
    ["2019 Subaru Outback Premium", "suv"],
    ["2020 Honda Accord EX", "sedan"],
    ["2018 Toyota Camry LE", "sedan"],
    ["2021 Tesla Model 3", "sedan"],
  ])("reads %s as a %s", (info, expected) => {
    expect(recognizeFrameBodyType(null, info).bodyType).toBe(expected);
  });

  it("does not let a substring decide the shape", () => {
    // "Savana" contains "van", "Silverado" contains "van" backwards-ish, and
    // "Rambler" contains "ram". A substring match would put a sedan on a van
    // outline and vice versa, silently, on a legal document.
    expect(recognizeFrameBodyType(null, "1965 Rambler Classic").bodyType).toBe("sedan");
    // Savana IS a van, but it must match on its own token, not on "van" inside it.
    const savana = recognizeFrameBodyType(null, "2019 GMC Savana 2500");
    expect(savana.bodyType).toBe("van");
    expect(savana.matched).toBe("savana");
  });

  it("prefers an explicit vehicleType over a model guessed from free text", () => {
    // A dispatcher who took the trouble to set the type beats a model name.
    const result = recognizeFrameBodyType("Sedan", "2021 Ford F-150 XLT");
    expect(result.bodyType).toBe("sedan");
    // RECOGNIZED, unlike the fallback that produces the same outline: someone
    // stated this, so the caption may say so.
    expect(result.recognized).toBe(true);
  });
});

describe("the unknown case — the owner's named hazard", () => {
  it("falls back to a sedan but reports that it did NOT recognize", () => {
    const result = recognizeFrameBodyType(null, "2009 Zastava Koral");
    expect(result.bodyType).toBe("sedan");
    // This is the flag the caption depends on. Without it a caller cannot tell
    // "this is a sedan" from "nobody identified this vehicle", and will print a
    // confident outline for a car no one recognized.
    expect(result.recognized).toBe(false);
    expect(result.matched).toBeNull();
  });

  it("reports not-recognized for an empty or missing vehicle", () => {
    for (const value of [null, undefined, ""]) {
      const result = recognizeFrameBodyType(value, value);
      expect(result).toEqual({
        bodyType: "sedan",
        recognized: false,
        matched: null,
      });
    }
  });

  it("recognizes a genuine sedan no more confidently than an unknown one", () => {
    // Both draw the same outline. Only `recognized` separates them, which is
    // exactly why the caption must read it rather than the body type.
    const known = recognizeFrameBodyType(null, "2020 Honda Accord EX");
    const unknown = recognizeFrameBodyType(null, "2009 Zastava Koral");
    expect(known.bodyType).toBe(unknown.bodyType);
    expect(known.recognized).toBe(false);
  });
});

describe("frameBodyTypeFor — the existing callers keep working", () => {
  it("still answers with a bare body type from vehicleType alone", () => {
    expect(frameBodyTypeFor("SUV")).toBe("suv");
    expect(frameBodyTypeFor("Pickup Truck")).toBe("pickup");
    expect(frameBodyTypeFor(null)).toBe("sedan");
  });

  it("now also reads vehicleInfo when given it", () => {
    expect(frameBodyTypeFor(null, "2008 Ford Super Duty F-450 DRW XL")).toBe("pickup");
  });
});
