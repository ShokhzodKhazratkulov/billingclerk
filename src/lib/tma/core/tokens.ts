/**
 * Signal Lane — the portable BillingClerk Driver design-token source.
 *
 * Keep every value platform-neutral. Web generates CSS from this object;
 * React Native will consume the same data directly.
 */

export type RgbTriplet = readonly [red: number, green: number, blue: number];
export const TMA_TOUCH_TARGET_MIN = 44;

export interface TmaColorTheme {
  surface: {
    dim: RgbTriplet;
    canvas: RgbTriplet;
    containerLowest: RgbTriplet;
    containerLow: RgbTriplet;
    container: RgbTriplet;
    containerHigh: RgbTriplet;
    containerHighest: RgbTriplet;
    bright: RgbTriplet;
  };
  ink: {
    primary: RgbTriplet;
    muted: RgbTriplet;
    subtle: RgbTriplet;
    inverse: RgbTriplet;
  };
  signal: {
    /**
     * The ONLY token allowed as a primary-action fill. Signal blue is for
     * "tap this next", never decoration or generic status.
     */
    action: RgbTriplet;
    onAction: RgbTriplet;
    soft: RgbTriplet;
    ink: RgbTriplet;
  };
  success: {
    /**
     * Green is reserved for money-in, verified, and delivered states.
     */
    solid: RgbTriplet;
    soft: RgbTriplet;
    ink: RgbTriplet;
  };
  danger: {
    /**
     * Red is reserved for damage, destructive actions, and exceptions.
     */
    solid: RgbTriplet;
    soft: RgbTriplet;
    ink: RgbTriplet;
  };
  warning: {
    solid: RgbTriplet;
    soft: RgbTriplet;
    ink: RgbTriplet;
  };
  outline: RgbTriplet;
  /** Control boundary that remains visible at 3:1 on every authored surface. */
  inputOutline: RgbTriplet;
}

export const tmaTokens = {
  identity: {
    name: "Signal Lane",
    signalName: "Dispatch Blue",
    principle: "The blue route beam always marks the one thing a driver should do next.",
  },
  color: {
    light: {
      surface: {
        dim: [218, 225, 234],
        canvas: [244, 247, 251],
        containerLowest: [255, 255, 255],
        containerLow: [249, 251, 253],
        container: [239, 244, 249],
        containerHigh: [229, 236, 244],
        containerHighest: [211, 222, 234],
        bright: [255, 255, 255],
      },
      ink: {
        primary: [9, 22, 38],
        muted: [76, 91, 110],
        subtle: [80, 96, 115],
        inverse: [255, 255, 255],
      },
      signal: {
        action: [0, 79, 225],
        onAction: [255, 255, 255],
        soft: [219, 231, 255],
        ink: [0, 55, 170],
      },
      success: {
        solid: [16, 112, 72],
        soft: [220, 246, 234],
        ink: [8, 83, 52],
      },
      danger: {
        solid: [190, 35, 49],
        soft: [255, 226, 230],
        ink: [146, 20, 34],
      },
      warning: {
        solid: [137, 91, 0],
        soft: [255, 241, 200],
        ink: [105, 69, 0],
      },
      outline: [161, 174, 190],
      inputOutline: [104, 120, 139],
    } satisfies TmaColorTheme,
    dark: {
      surface: {
        dim: [4, 10, 18],
        canvas: [7, 16, 28],
        containerLowest: [3, 9, 16],
        containerLow: [11, 23, 38],
        container: [15, 31, 49],
        containerHigh: [23, 42, 63],
        containerHighest: [34, 55, 78],
        bright: [48, 70, 94],
      },
      ink: {
        primary: [244, 248, 252],
        muted: [178, 192, 208],
        subtle: [164, 182, 202],
        inverse: [4, 20, 52],
      },
      signal: {
        action: [113, 160, 255],
        onAction: [4, 20, 52],
        soft: [20, 48, 91],
        ink: [181, 205, 255],
      },
      success: {
        solid: [86, 214, 148],
        soft: [12, 58, 41],
        ink: [155, 238, 194],
      },
      danger: {
        solid: [255, 129, 139],
        soft: [81, 25, 34],
        ink: [255, 185, 192],
      },
      warning: {
        solid: [244, 197, 97],
        soft: [73, 51, 10],
        ink: [255, 225, 157],
      },
      outline: [62, 82, 105],
      inputOutline: [124, 150, 180],
    } satisfies TmaColorTheme,
  },
  spacing: {
    0: 0,
    1: 4,
    2: 8,
    3: 12,
    4: 16,
    5: 20,
    6: 24,
    8: 32,
    10: 40,
    12: 48,
    16: 64,
  },
  typography: {
    family: {
      sans: [
        "-apple-system",
        "BlinkMacSystemFont",
        "SF Pro Text",
        "Roboto",
        "Segoe UI",
        "system-ui",
        "Helvetica Neue",
        "Arial",
        "sans-serif",
      ],
      mono: [
        "ui-monospace",
        "SF Mono",
        "SFMono-Regular",
        "Menlo",
        "Roboto Mono",
        "Consolas",
        "monospace",
      ],
    },
    scale: {
      caption: { size: 11, lineHeight: 14, weight: 700, trackingRatio: 0.08 },
      label: { size: 12, lineHeight: 16, weight: 700, trackingRatio: 0.06 },
      bodySmall: { size: 14, lineHeight: 20, weight: 500, trackingRatio: 0 },
      body: { size: 16, lineHeight: 22, weight: 500, trackingRatio: -0.01 },
      title: { size: 20, lineHeight: 24, weight: 750, trackingRatio: -0.02 },
      display: { size: 28, lineHeight: 32, weight: 800, trackingRatio: -0.03 },
      hero: { size: 36, lineHeight: 40, weight: 850, trackingRatio: -0.035 },
    },
  },
  radius: {
    control: 12,
    card: 16,
    hero: 24,
    pill: 999,
  },
  motion: {
    fastMs: 140,
    baseMs: 220,
    easingControlPoints: [0.22, 1, 0.36, 1],
  },
  elevation: {
    subtle: {
      offsetX: 0,
      offsetY: 1,
      blur: 2,
      spread: 0,
      color: [4, 20, 52] as RgbTriplet,
      opacity: 0.08,
    },
    raised: {
      offsetX: 0,
      offsetY: 14,
      blur: 36,
      spread: -22,
      color: [4, 20, 52] as RgbTriplet,
      opacity: 0.42,
    },
  },
  layout: {
    touchTargetMin: TMA_TOUCH_TARGET_MIN,
    contentMax: 560,
  },
} as const;

export type TmaTokens = typeof tmaTokens;
