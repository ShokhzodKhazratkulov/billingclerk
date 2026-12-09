import { describe, it, expect } from "vitest";
import {
    parseMoneyInput,
    formatMoneyOnBlur,
    maskPhoneInput,
    isCompleteVin,
    normalizeVinInput,
    VIN_MAXLENGTH,
} from "./form-format";

/**
 * form-format is the DISPLAY-edge layer for the forms tier (Phase 3). It never
 * touches integer cents — that authority is money.ts. Its whole job is turning
 * what a human types into a clean display string (and a null-on-empty signal),
 * so the value handed to the API is already what money.ts's toCents expects.
 * The red cases here are the ones that break naive `parseFloat` money handling.
 */

describe("parseMoneyInput — returns a normalized dollar STRING (or '' for empty)", () => {
    it("strips $ and thousands commas", () => {
        expect(parseMoneyInput("$1,250.50")).toBe("1250.50");
        expect(parseMoneyInput("1,250")).toBe("1250.00");
    });

    it("pads to two decimals", () => {
        expect(parseMoneyInput("1250.5")).toBe("1250.50");
        expect(parseMoneyInput("7")).toBe("7.00");
    });

    it("uses the same cents rounding as the collection and API boundaries", () => {
        expect(parseMoneyInput("1.999")).toBe("2.00");
        expect(parseMoneyInput("101.235")).toBe("101.24");
        expect(parseMoneyInput("101.234")).toBe("101.23");
    });

    it("treats empty / whitespace as empty string (the 'field cleared' signal)", () => {
        expect(parseMoneyInput("")).toBe("");
        expect(parseMoneyInput("   ")).toBe("");
        expect(parseMoneyInput("$")).toBe("");
        expect(parseMoneyInput(",")).toBe("");
    });

    it("returns empty string for non-numeric garbage (never NaN, never '0.00' — empty means empty)", () => {
        expect(parseMoneyInput("abc")).toBe("");
        expect(parseMoneyInput("$$")).toBe("");
        expect(formatMoneyOnBlur("9".repeat(400))).toBe("");
        expect(formatMoneyOnBlur("9007199254740992")).toBe("");
    });

    it("rejects negatives instead of silently changing their value", () => {
        expect(parseMoneyInput("-5")).toBe("");
    });

    it("rejects malformed grouping and annotated/date-shaped OCR money", () => {
        expect(parseMoneyInput("1,2,3")).toBe("");
        expect(parseMoneyInput("1200 USD / 2 cars")).toBe("");
        expect(parseMoneyInput("12-15-2026")).toBe("");
        expect(parseMoneyInput("1200garbage")).toBe("");
    });

    it("keeps a lone leading dot sane", () => {
        expect(parseMoneyInput(".5")).toBe("0.50");
    });
});

describe("formatMoneyOnBlur — display string WITH the $ and grouping for the input to show", () => {
    it("wraps a parsed value in currency formatting", () => {
        expect(formatMoneyOnBlur("1250.5")).toBe("$1,250.50");
        expect(formatMoneyOnBlur("$1,250.50")).toBe("$1,250.50");
    });

    it("returns empty string for an empty field (never '$0.00' on a blank the user never touched)", () => {
        expect(formatMoneyOnBlur("")).toBe("");
        expect(formatMoneyOnBlur("   ")).toBe("");
    });

    it("shows an explicit zero the user actually typed", () => {
        expect(formatMoneyOnBlur("0")).toBe("$0.00");
    });
});

describe("maskPhoneInput — US 10-digit progressive mask, tolerant of paste", () => {
    it("formats a full 10-digit number", () => {
        expect(maskPhoneInput("5551234567")).toBe("(555) 123-4567");
    });

    it("formats progressively as digits arrive", () => {
        expect(maskPhoneInput("555")).toBe("(555");
        expect(maskPhoneInput("5551")).toBe("(555) 1");
        expect(maskPhoneInput("555123")).toBe("(555) 123");
        expect(maskPhoneInput("5551234")).toBe("(555) 123-4");
    });

    it("strips non-digits from pasted formatted input", () => {
        expect(maskPhoneInput("(555) 123-4567")).toBe("(555) 123-4567");
        expect(maskPhoneInput("555.123.4567")).toBe("(555) 123-4567");
        expect(maskPhoneInput("+1 555 123 4567")).toBe("(555) 123-4567");
    });

    it("caps at 10 digits (drops the overflow)", () => {
        expect(maskPhoneInput("55512345670000")).toBe("(555) 123-4567");
    });

    it("empty stays empty", () => {
        expect(maskPhoneInput("")).toBe("");
    });
});

describe("VIN helpers", () => {
    it("VIN_MAXLENGTH preserves the wire's bounded raw evidence", () => {
        expect(VIN_MAXLENGTH).toBe(40);
    });

    it("normalizes PDF separators in an otherwise exact VIN", () => {
        expect(normalizeVinInput("1HGCM82633A 004352")).toBe("1HGCM82633A004352");
        expect(normalizeVinInput("1hgcm82633a.004352")).toBe("1HGCM82633A004352");
        expect(normalizeVinInput("1HGCM82633A\u200B004352")).toBe("1HGCM82633A004352");
    });

    it("does not manufacture a VIN from unrelated OCR label text", () => {
        expect(normalizeVinInput("VIN: 1HGCM82633A004352")).toBe("VIN: 1HGCM82633A004352");
    });

    it("isCompleteVin is true only at exactly 17 valid chars (no I/O/Q, per VIN spec)", () => {
        expect(isCompleteVin("1HGCM82633A004352")).toBe(true); // 17, valid
        expect(isCompleteVin("1HGCM82633A00435")).toBe(false); // 16
        expect(isCompleteVin("1HGCM82633A0043521")).toBe(false); // 18
    });

    it("isCompleteVin rejects the VIN-forbidden letters I, O, Q", () => {
        expect(isCompleteVin("1HGCM82633A0043I2")).toBe(false); // contains I
        expect(isCompleteVin("1HGCM82633A0043O2")).toBe(false); // contains O
        expect(isCompleteVin("1HGCM82633A0043Q2")).toBe(false); // contains Q
    });

    it("isCompleteVin treats empty as incomplete (not invalid — VIN is optional, blank is allowed at the schema level)", () => {
        expect(isCompleteVin("")).toBe(false);
    });
});
