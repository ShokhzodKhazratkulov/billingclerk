import { describe, it, expect } from "vitest";
import {
  CONDITION_COMMON_CODES,
  FRAME_COORD_MAX,
  FRAME_COORD_MIN,
  FRAME_VIEWS,
  bodyAreaLabel,
  clampNorm,
} from "./inspection-body-area";
import { DAMAGE_CODES, FRAME_VIEW_LIST } from "./inspection-shared";

describe("bodyAreaLabel — null in, null out", () => {
  // view/x/y are all-three-or-none on the wire (validation.ts's refine). An
  // angle with no vehicle outline — odometer, keys, VIN — must never produce a
  // fabricated panel name on a legal document.
  it("returns null when the view is absent", () => {
    expect(bodyAreaLabel(null, 0.4, 0.6)).toBeNull();
  });

  it("returns null when either coordinate is absent", () => {
    expect(bodyAreaLabel("left", null, 0.6)).toBeNull();
    expect(bodyAreaLabel("left", 0.4, null)).toBeNull();
    expect(bodyAreaLabel("left", null, null)).toBeNull();
  });
});

describe("bodyAreaLabel — side views", () => {
  it("produces the spec's own example with zero typing", () => {
    expect(bodyAreaLabel("left", 0.4, 0.6)).toBe("Left front door");
  });

  const lowerBands: [number, string][] = [
    [0.05, "front bumper"],
    [0.2, "front fender"],
    [0.4, "front door"],
    [0.7, "rear panel"],
    [0.9, "rear bumper"],
  ];

  it.each(lowerBands)("driver side, x=%s below the beltline → %s", (x, band) => {
    expect(bodyAreaLabel("left", x, 0.6)).toBe(`Left ${band}`);
  });

  const upperBands: [number, string][] = [
    [0.05, "hood"],
    [0.2, "hood"],
    [0.4, "front window"],
    [0.7, "rear window"],
    [0.9, "rear glass"],
  ];

  it.each(upperBands)("driver side, x=%s above the beltline → %s", (x, band) => {
    expect(bodyAreaLabel("left", x, 0.2)).toBe(`Left ${band}`);
  });

  it("splits the body from the glass at y = 0.38 exactly", () => {
    expect(bodyAreaLabel("left", 0.4, 0.38)).toBe("Left front door");
    expect(bodyAreaLabel("left", 0.4, 0.3799)).toBe("Left front window");
  });

  it("treats each longitudinal band edge as the start of the next band", () => {
    expect(bodyAreaLabel("left", 0.1199, 0.6)).toBe("Left front bumper");
    expect(bodyAreaLabel("left", 0.12, 0.6)).toBe("Left front fender");
    expect(bodyAreaLabel("left", 0.32, 0.6)).toBe("Left front door");
    expect(bodyAreaLabel("left", 0.58, 0.6)).toBe("Left rear panel");
    expect(bodyAreaLabel("left", 0.8, 0.6)).toBe("Left rear bumper");
  });
});

describe("bodyAreaLabel — the mirror rule", () => {
  // Only the ARTWORK is mirrored for "right" (vehicle-frames.tsx wraps the
  // <image> alone in scale(-1,1); mobile does the same with scaleX: -1). So x
  // is the fraction from the left edge of what the driver SEES, and the same
  // displayed x is the nose on one side and the tail on the other. Getting this
  // backwards redraws every passenger-side marker at the wrong end of the car.
  it("puts the same displayed x at opposite ends of the car", () => {
    expect(bodyAreaLabel("left", 0.05, 0.6)).toBe("Left front bumper");
    expect(bodyAreaLabel("right", 0.05, 0.6)).toBe("Right rear bumper");
    expect(bodyAreaLabel("left", 0.95, 0.6)).toBe("Left rear bumper");
    expect(bodyAreaLabel("right", 0.95, 0.6)).toBe("Right front bumper");
  });

  it("keeps the side word tied to the view while the band follows the flip", () => {
    // Displayed x = 0.6 on the passenger side is t = 0.4 from the nose, the
    // same panel the driver side reports at displayed x = 0.4.
    expect(bodyAreaLabel("right", 0.6, 0.6)).toBe("Right front door");
    expect(bodyAreaLabel("right", 0.4, 0.6)).toBe("Right rear panel");
  });
});

describe("bodyAreaLabel — front and rear faces", () => {
  // Looking at the FRONT of a vehicle, the vehicle's left (driver) side is on
  // the viewer's right. The rear view needs no flip.
  it("flips lateral on the front view and not on the rear", () => {
    expect(bodyAreaLabel("front", 0.1, 0.8)).toBe("Front bumper, right");
    expect(bodyAreaLabel("rear", 0.1, 0.8)).toBe("Rear bumper, left");
    expect(bodyAreaLabel("front", 0.9, 0.8)).toBe("Front bumper, left");
    expect(bodyAreaLabel("rear", 0.9, 0.8)).toBe("Rear bumper, right");
  });

  it("bands the face vertically", () => {
    expect(bodyAreaLabel("front", 0.5, 0.1)).toBe("Windshield, center");
    expect(bodyAreaLabel("front", 0.5, 0.5)).toBe("Grille, center");
    expect(bodyAreaLabel("front", 0.5, 0.9)).toBe("Front bumper, center");
    expect(bodyAreaLabel("rear", 0.5, 0.1)).toBe("Rear window, center");
    expect(bodyAreaLabel("rear", 0.5, 0.5)).toBe("Tailgate, center");
    expect(bodyAreaLabel("rear", 0.5, 0.9)).toBe("Rear bumper, center");
  });
});

describe("bodyAreaLabel — top view", () => {
  // The silhouette is laterally symmetric, so which screen edge is the
  // vehicle's left is an unverifiable convention. Emitting a side word there
  // would print a possibly-wrong left/right on a legal artifact for no gain.
  it("emits no side word", () => {
    expect(bodyAreaLabel("top", 0.1, 0.2)).toBe("Hood");
    expect(bodyAreaLabel("top", 0.5, 0.8)).toBe("Roof");
    expect(bodyAreaLabel("top", 0.9, 0.5)).toBe("Rear deck");
  });

  it("ignores y entirely", () => {
    expect(bodyAreaLabel("top", 0.5, 0.01)).toBe(bodyAreaLabel("top", 0.5, 0.99));
  });
});

describe("bodyAreaLabel — bands are evaluated against the CLAMPED coordinate", () => {
  // The BOL draws clampNorm(x), so a label describing the raw tap would name a
  // different panel than the one the printed marker sits on.
  it("labels an out-of-range tap as the point that will actually be drawn", () => {
    expect(bodyAreaLabel("left", -5, 0.6)).toBe("Left front bumper");
    expect(bodyAreaLabel("left", 5, 0.6)).toBe("Left rear bumper");
  });

  it("labels a non-finite coordinate as the center rather than throwing", () => {
    expect(bodyAreaLabel("left", Number.NaN, 0.6)).toBe("Left front door");
    expect(bodyAreaLabel("top", Number.POSITIVE_INFINITY, 0.5)).toBe("Roof");
  });
});

describe("bodyAreaLabel — total over every view", () => {
  it("returns a usable label for every frame view", () => {
    for (const view of FRAME_VIEW_LIST) {
      const label = bodyAreaLabel(view, 0.5, 0.5);
      expect(label).toBeTruthy();
      // `area` is String? capped at 120 in validation.ts.
      expect((label ?? "").length).toBeLessThanOrEqual(120);
    }
  });
});

describe("clampNorm — marker coordinate clamp", () => {
  it("clamps into the placeable range", () => {
    expect(clampNorm(0)).toBe(FRAME_COORD_MIN);
    expect(clampNorm(1)).toBe(FRAME_COORD_MAX);
    expect(clampNorm(-5)).toBe(FRAME_COORD_MIN);
    expect(clampNorm(5)).toBe(FRAME_COORD_MAX);
  });

  it("passes an in-range coordinate through untouched", () => {
    expect(clampNorm(0.5)).toBe(0.5);
  });

  it("falls back to the center for a non-finite input", () => {
    expect(clampNorm(Number.NaN)).toBe(0.5);
  });
});

describe("FRAME_VIEWS — display list stays in lockstep with the shared value list", () => {
  it("covers every value in order", () => {
    expect(FRAME_VIEWS.map((v) => v.value)).toEqual(FRAME_VIEW_LIST);
  });

  it("labels every view", () => {
    for (const view of FRAME_VIEWS) expect(view.label.length).toBeGreaterThan(0);
  });
});

describe("CONDITION_COMMON_CODES — the codes offered without expanding More types", () => {
  it("are all real legend codes", () => {
    for (const code of CONDITION_COMMON_CODES) {
      expect(DAMAGE_CODES[code]).toBeTruthy();
    }
  });

  it("has no duplicates and stays small enough for a one-row picker", () => {
    expect(new Set(CONDITION_COMMON_CODES).size).toBe(CONDITION_COMMON_CODES.length);
    expect(CONDITION_COMMON_CODES.length).toBeLessThanOrEqual(6);
  });
});
