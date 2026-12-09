/**
 * Per-driver color identity (dispatch UX pass). Pure, zero server imports (C-8:
 * this is shared by client components across dispatch — a "use client" file
 * importing anything that transitively pulls in db/with-org/qbo/pg breaks the
 * build with "Can't resolve 'dns'/'fs'", and only `npm run build` catches it).
 *
 * Deterministic: the SAME driver id always maps to the SAME palette slot, so a
 * driver's color never changes across renders/reloads without a server-side
 * color column. Extracted from ui/avatar.tsx's original AVATAR_PALETTE/hash
 * (that file now re-exports from here — one hash implementation, not two).
 *
 * Palette: 8 hues, not the base 5-hue chart ramp. With ~10 drivers on a
 * roster, 5 categorical slots collide constantly (birthday-paradox: 10 draws
 * into 5 buckets all-but-guarantees a repeat), which defeats the point of a
 * color IDENTITY. chart-6/7/8 (globals.css) bisect the original ramp's three
 * widest hue gaps — same oklch L/C authoring style as chart-1..5, light+dark
 * blocks — so 8 stops stay visually separable while remaining "in-system"
 * (no ad hoc hex, no raw arbitrary colors).
 */

export interface DriverColor {
  /** Tailwind background class, e.g. "bg-chart-3". */
  bg: string;
  /** Tailwind text classes for contrast-safe initials/text on `bg`. */
  fg: string;
}

const DRIVER_COLOR_PALETTE: readonly DriverColor[] = [
  // Chart 1 crosses the contrast midpoint between themes: white clears 5.17:1
  // on the light stop, while black clears 5.61:1 on the brighter dark stop.
  { bg: "bg-chart-1", fg: "text-white dark:text-black" },
  // The remaining stops are bright enough that dark ink clears AA in both
  // themes. White measured as low as 1.90:1 on the installed palette.
  { bg: "bg-chart-2", fg: "text-black" },
  { bg: "bg-chart-3", fg: "text-black" },
  { bg: "bg-chart-4", fg: "text-black" },
  { bg: "bg-chart-5", fg: "text-black" },
  { bg: "bg-chart-6", fg: "text-black" },
  { bg: "bg-chart-7", fg: "text-black" },
  { bg: "bg-chart-8", fg: "text-black" },
];

/**
 * Cheap, deterministic string hash (djb2 variant) — same input always maps to
 * the same palette slot, so a given id/name always renders the same color
 * across the app without any lookup table or server-assigned color.
 */
export function hashStringToIndex(input: string, modulo: number): number {
  let hash = 5381;
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 33) ^ input.charCodeAt(i);
  }
  // >>> 0 forces an unsigned 32-bit value before the modulo.
  return (hash >>> 0) % modulo;
}

/** Picks a stable palette entry for `seed` (typically a driver id). */
export function getDriverColor(seed: string): DriverColor {
  return DRIVER_COLOR_PALETTE[hashStringToIndex(seed, DRIVER_COLOR_PALETTE.length)];
}

/**
 * First letters of up to the first two words, uppercased — "Jane Doe" → "JD",
 * a single-word name → its first two characters ("Cher" → "CH"), and an
 * empty/whitespace-only name → "" (callers render a neutral fallback glyph).
 */
export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
