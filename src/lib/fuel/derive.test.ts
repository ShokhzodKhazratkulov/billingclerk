import { describe, expect, it } from "vitest";
import { MoneyError } from "@/lib/money";
import { formatGallons, formatMpg, mpgHundredths, parseGallonsToThousandths, pricePerGallonCents, sumFuel } from "./derive";

describe("fuel arithmetic (C-5)", () => {
  it("gallons: up to three decimals, thousands separators, bounded, positive", () => {
    expect(parseGallonsToThousandths("123.456")).toBe(123456);
    expect(parseGallonsToThousandths("1,234.5")).toBe(1234500);
    expect(parseGallonsToThousandths("12")).toBe(12000);
    expect(parseGallonsToThousandths("12.3456")).toBeNull();
    expect(parseGallonsToThousandths("0")).toBeNull();
    expect(parseGallonsToThousandths("-3")).toBeNull();
    expect(parseGallonsToThousandths("10001")).toBeNull();
    expect(formatGallons(123456)).toBe("123.456");
    expect(formatGallons(2500)).toBe("2.5");
    expect(formatGallons(12000)).toBe("12");
  });
  it("price per gallon rounds half-up once and throws on garbage", () => {
    expect(pricePerGallonCents(41287, 123456)).toBe(334); // 3.3443 → $3.34
    expect(pricePerGallonCents(1250, 2500)).toBe(500);
    expect(() => pricePerGallonCents(-1, 100)).toThrow(MoneyError);
    expect(() => pricePerGallonCents(100, 0)).toThrow(MoneyError);
  });
  it("sums integers, refuses non-integers; MPG in hundredths from a span", () => {
    expect(sumFuel([{ gallonsThousandths: 123456, totalCents: 41287 }, { gallonsThousandths: 2500, totalCents: 1250 }])).toEqual({ purchases: 2, gallonsThousandths: 125956, totalCents: 42537 });
    expect(() => sumFuel([{ gallonsThousandths: 1.5, totalCents: 1 }])).toThrow(MoneyError);
    expect(mpgHundredths(1000, 150000)).toBe(667); // 1000 mi / 150 gal = 6.67
    expect(mpgHundredths(null, 150000)).toBeNull();
    expect(mpgHundredths(1000, 0)).toBeNull();
    expect(formatMpg(667)).toBe("6.67");
    expect(formatMpg(996)).toBe("9.96");
    expect(formatMpg(null)).toBe("—");
  });
});
