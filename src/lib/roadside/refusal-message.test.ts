import { describe, expect, it } from "vitest";
import { RequestJsonError } from "@/lib/hooks/request-json";
import { ROADSIDE_REFUSAL_STATUS } from "./write";
import { roadsideRefusalMessage } from "./refusal-message";

/** Every writer refusal code has a sentence (C-63: never a bare code for a known refusal). */
describe("roadsideRefusalMessage", () => {
  it("maps EVERY code in ROADSIDE_REFUSAL_STATUS to a sentence, not the raw code", () => {
    for (const code of Object.keys(ROADSIDE_REFUSAL_STATUS)) {
      const message = roadsideRefusalMessage(new RequestJsonError(code, ROADSIDE_REFUSAL_STATUS[code as keyof typeof ROADSIDE_REFUSAL_STATUS]));
      expect(message, code).not.toBe(code);
      expect(message.length, code).toBeGreaterThan(10);
    }
  });

  it("reads a 400 validation body's first issue and an unknown code surfaces raw", () => {
    expect(
      roadsideRefusalMessage(new RequestJsonError("Invalid input", 400, null, { error: "Invalid input", issues: [{ path: ["driverId"], message: "A driver is required" }] }))
    ).toBe("driverId: A driver is required");
    expect(roadsideRefusalMessage(new RequestJsonError("something-new", 409))).toBe("something-new");
    expect(roadsideRefusalMessage(new Error("Network error"))).toBe("Network error");
  });
});
