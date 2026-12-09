import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Source guard for the printed BOL's condition section.
 *
 * Neither vitest config in this repository collects `.tsx` — root and mobile
 * both run `environment: "node"` over `*.test.ts` — so this component cannot be
 * rendered by any suite that exists. The DECISION therefore lives in
 * `inspection-attestation-copy.ts` and is asserted directly; what a text guard
 * can still pin is that the component actually routes through it, and that the
 * two columns are given DIFFERENT phases.
 *
 * Comments are stripped first. A guard that matches its own explaining comment
 * protects nothing.
 */
const SOURCE = readFileSync(
  path.join(path.dirname(new URL(import.meta.url).pathname), "inspection-document.tsx"),
  "utf8"
);
const CODE = SOURCE.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

describe("the unbacked clean claim is gone", () => {
  it("no longer prints a positive claim off an empty list", () => {
    // The deleted string. Its own comment said the quiet part out loud — "an
    // empty list is a positive claim about the vehicle's condition, and it
    // should read like one" — which was right about the reading and wrong about
    // who had made the claim.
    expect(CODE).not.toContain("No condition exceptions recorded");
  });

  it("decides the sentence in the pure module, not inline", () => {
    expect(CODE).toContain("conditionStatement(");
    // No second copy of the branch. A fallback inside the component would print
    // one sentence under both columns, and the delivery author is not the
    // driver.
    expect(CODE).not.toMatch(/attestedAt\s*\?\s*["'`]/);
  });
});

describe("the two columns are told which phase they are", () => {
  it("passes Pickup to the origin column and Delivery to the destination one", () => {
    const origin = CODE.slice(CODE.indexOf("Driver's assessment at origin"));
    const originProps = origin.slice(0, origin.indexOf("/>"));
    expect(originProps).toContain('phase="Pickup"');
    expect(originProps).toContain("attestedAt={pickup.conditionNoDamageAt}");

    const destination = CODE.slice(CODE.indexOf("Consignee's exception at destination"));
    const destinationProps = destination.slice(0, destination.indexOf("/>"));
    expect(destinationProps).toContain('phase="Delivery"');
    expect(destinationProps).toContain("attestedAt={delivery.conditionNoDamageAt}");
  });

  it("reads each column's instant from its OWN phase", () => {
    // One LoadInspection row spans both phases. Passing the pickup instant to
    // the delivery column would print a clean claim about a delivery nobody
    // reviewed, sourced from a review that happened days earlier in a different
    // state.
    expect(CODE).not.toContain("attestedAt={pickup.conditionNoDamageAt}\n            phase=\"Delivery\"");
    const deliveryBlock = CODE.slice(CODE.indexOf("Consignee's exception at destination"));
    expect(deliveryBlock.slice(0, deliveryBlock.indexOf("/>"))).not.toContain("pickup.");
  });
});

describe("the schematic caption survives on the printed page", () => {
  it("says the outline is schematic, and says something different when unrecognized", () => {
    // A real Ship.Cars BOL in this project's evidence draws an F-450 dually as
    // a four-door sedan for a claims adjuster. Withholding that from the reader
    // is the asymmetry that gets an exhibit excluded.
    expect(CODE).toContain("schematic, not to scale");
    expect(CODE).toContain("recognition.recognized");
    expect(CODE).toContain("body type was not identified");
  });
});
