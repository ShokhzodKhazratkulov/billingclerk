import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  FRAME_ART,
  type FrameArtView,
  type FrameBodyType,
} from "./vehicle-frames-paths";

/**
 * FRAME_ART is a table of numbers that must equal the actual pixels of sixteen
 * PNGs, and until now NOTHING checked that.
 *
 * Those numbers are not decoration. Every marker on a signed BOL is placed by
 * letterboxing a container to `w / h`, so a wrong ratio moves a recorded damage
 * mark on a legal document — and moves it consistently, which is worse than
 * moving it randomly, because it looks deliberate. Re-slicing the art, running
 * it through an optimiser, or swapping one body type's silhouette all change the
 * bytes while leaving every existing test green.
 *
 * The guard reads the PNG IHDR chunk directly rather than trusting a manifest.
 * A manifest is another copy of the same claim; the bytes are the fact.
 */
const BODY_TYPES: FrameBodyType[] = ["sedan", "suv", "pickup", "van"];
const ART_VIEWS: FrameArtView[] = ["left", "front", "rear", "top"];

const WEB_FRAMES = path.join(process.cwd(), "public", "frames");
const MOBILE_FRAMES = path.join(
  process.cwd(),
  "apps",
  "mobile",
  "assets",
  "inspection-frames"
);

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

interface PngHeader {
  width: number;
  height: number;
  colorType: number;
}

/** Parse the IHDR chunk. Fixed offsets: the signature is 8 bytes, then a 4-byte
 *  length and the "IHDR" tag, then width and height as big-endian uint32. */
function readPngHeader(file: string): PngHeader {
  const buffer = readFileSync(file);
  expect(
    buffer.subarray(0, 8).equals(PNG_SIGNATURE),
    `${file} is not a PNG`
  ).toBe(true);
  expect(buffer.subarray(12, 16).toString("ascii"), `${file} IHDR`).toBe("IHDR");
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
    colorType: buffer.readUInt8(25),
  };
}

describe("FRAME_ART matches the bytes it claims to describe", () => {
  it("equals the real pixel dimensions of every web frame asset", () => {
    for (const body of BODY_TYPES) {
      for (const view of ART_VIEWS) {
        const header = readPngHeader(path.join(WEB_FRAMES, `${body}-${view}.png`));
        expect(
          { w: header.width, h: header.height },
          `public/frames/${body}-${view}.png`
        ).toEqual(FRAME_ART[body][view]);
      }
    }
  });

  it("keeps the mobile copies dimensionally identical to the web originals", () => {
    // The two sets are DIFFERENT BYTES on purpose — see the colour-type test
    // below — but they must describe the same geometry, because one FRAME_ART
    // table letterboxes both. A driver placing a mark on the phone and an
    // adjuster reading it on the BOL are looking at the same coordinate space
    // only for as long as this holds.
    for (const body of BODY_TYPES) {
      for (const view of ART_VIEWS) {
        const mobile = readPngHeader(
          path.join(MOBILE_FRAMES, `${body}-${view}.png`)
        );
        expect(
          { w: mobile.width, h: mobile.height },
          `apps/mobile/assets/inspection-frames/${body}-${view}.png`
        ).toEqual(FRAME_ART[body][view]);
      }
    }
  });

  it("documents why the two sets are not byte-identical", () => {
    // Measured, not assumed. Every MOBILE asset is colour type 4 (grayscale +
    // alpha) so `expo-image` can `tintColor` the outline to the active palette.
    // The WEB set is a MIX of type 2 (truecolour) and type 3 (palette) — an
    // earlier note in the design brief called it uniformly type 2, which is
    // wrong and would have made this guard red on arrival.
    //
    // Pinned so that "just re-export both sets from one source" is a decision
    // someone makes on purpose: flattening the mobile alpha silently kills the
    // tint, and it fails as an invisible-outline bug on a device, not here.
    const mobileColorTypes = new Set<number>();
    const webColorTypes = new Set<number>();
    for (const body of BODY_TYPES) {
      for (const view of ART_VIEWS) {
        mobileColorTypes.add(
          readPngHeader(path.join(MOBILE_FRAMES, `${body}-${view}.png`)).colorType
        );
        webColorTypes.add(
          readPngHeader(path.join(WEB_FRAMES, `${body}-${view}.png`)).colorType
        );
      }
    }
    expect([...mobileColorTypes].sort()).toEqual([4]);
    expect([...webColorTypes].sort()).toEqual([2, 3]);
  });

  it("covers every body type and view the renderers can ask for", () => {
    // A body type added to FRAME_ART with no artwork behind it renders nothing
    // and places marks against a zero rect.
    expect(Object.keys(FRAME_ART).sort()).toEqual([...BODY_TYPES].sort());
    for (const body of BODY_TYPES) {
      expect(Object.keys(FRAME_ART[body]).sort()).toEqual([...ART_VIEWS].sort());
    }
  });
});
