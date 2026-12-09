/**
 * complianceRefusalMessage — the compliance-write refusal -> operator-copy
 * mapper (moved out of document-version-drawer.tsx so it is unit-testable;
 * antd's Drawer does not render under renderToStaticMarkup, which is why
 * this seam had NO unit coverage before docs/DEFECT_LOG.md C-27,
 * D-2026-0829-1 — only the real-browser journey (e2e/compliance-journey.spec.ts)
 * ever exercised the request-json.ts -> drawer hand-off).
 *
 * The regression this guards: reading the STRUCTURED error, never
 * `JSON.parse(error.message)` — `.message` on a compliance refusal is
 * already reduced to the bare code string by request-json.ts, so re-parsing
 * it as JSON always throws. Falsified live while writing this file: reverting
 * `complianceRefusalMessage` to the old `JSON.parse(error.message)` shape
 * turns 5 of the 8 cases below red (missing-consent no longer names the
 * agreement, expiry-required/slot-archived fall back to the generic
 * "Couldn't save", and the unmapped-code case regresses too) — restored by
 * editing back.
 *
 * `RequestJsonError.code` reads a `body.code` field the compliance routes
 * never send (they only ever send `body.error`, which `.message` already
 * is — measured live against a real 422:
 * `{"error":"missing-consent","requires":"MvrConsent"}`, `.code` came back
 * `null`). So these fixtures leave `code` null throughout, exactly like a
 * real compliance RequestJsonError, and complianceRefusalMessage reads the
 * refusal identity off `.message` + the rest of the detail off `.detail`.
 */
import { describe, expect, it } from "vitest";
import { complianceRefusalMessage } from "./compliance-ui";
import { RequestJsonError } from "./hooks/request-json";

describe("complianceRefusalMessage", () => {
  it("names the required agreement on missing-consent", () => {
    const error = new RequestJsonError("missing-consent", 422, null, {
      error: "missing-consent",
      requires: "MvrConsent",
    });
    expect(complianceRefusalMessage(error)).toBe(
      "A signed MvrConsent is required before this can be recorded."
    );
  });

  it("falls back to the word 'consent' if the server omits requires", () => {
    const error = new RequestJsonError("missing-consent", 422, null, {
      error: "missing-consent",
    });
    expect(complianceRefusalMessage(error)).toBe(
      "A signed consent is required before this can be recorded."
    );
  });

  it("maps expiry-required to its sentence", () => {
    const error = new RequestJsonError("expiry-required", 422, null, {
      error: "expiry-required",
    });
    expect(complianceRefusalMessage(error)).toBe(
      "An expiration date is required for this document."
    );
  });

  it("maps slot-archived to its sentence", () => {
    const error = new RequestJsonError("slot-archived", 409, null, {
      error: "slot-archived",
    });
    expect(complianceRefusalMessage(error)).toBe(
      "This category was archived — reopen it before adding a version."
    );
  });

  it("surfaces an unmapped code AS the raw code, not a generic message", () => {
    const error = new RequestJsonError("some-future-code", 400, null, {
      error: "some-future-code",
    });
    expect(complianceRefusalMessage(error)).toBe("some-future-code");
  });

  it("falls back to the generic message when the response carried no error text at all", () => {
    // request-json.ts's own fallback path: a non-JSON / empty error body.
    const error = new RequestJsonError("", 500, null, undefined);
    expect(complianceRefusalMessage(error)).toBe("Couldn't save. Please try again.");
  });

  it("falls back to a plain Error's own message (network/session errors)", () => {
    expect(
      complianceRefusalMessage(new Error("Network error. Check your connection and try again."))
    ).toBe("Network error. Check your connection and try again.");
  });

  it("never throws on a non-Error, non-RequestJsonError value", () => {
    expect(complianceRefusalMessage("not an error")).toBe("Couldn't save. Please try again.");
  });
});
