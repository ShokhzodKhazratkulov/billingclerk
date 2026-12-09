/**
 * The signature geometry, as a pure module.
 *
 * C-75 (D-2026-0909-1): the pad this serves draws on the UI thread, so every
 * function here that a gesture callback or `useAnimatedProps` calls carries
 * the `'worklet'` directive — a plain module function invoked from a worklet
 * throws inside the worklet runtime, and an uncaught worklet throw aborts the
 * process instead of showing a red box (the same trap `use-camera-zoom.ts`
 * documents). The directive is an ordinary string statement under Node, so
 * these stay directly unit-testable.
 *
 * Keeping the geometry OUT of the component is what makes the smoothing and
 * the min-distance filter testable at all: the package
 * runs vitest in a `node` environment with no React renderer, so anything
 * living inside the component can only ever be guarded by reading its source.
 */

export type SignaturePoint = { readonly x: number; readonly y: number };
export type SignatureStroke = readonly SignaturePoint[];

/** Pen weight, in points, on the surface the stroke was drawn on. */
export const SIGNATURE_STROKE_WIDTH = 3;

/**
 * Points closer together than this are dropped. A finger on a 120Hz screen
 * emits samples a fraction of a point apart; keeping them all buys no visible
 * detail and lengthens the path string (and so the per-frame work) for
 * nothing.
 */
export const SIGNATURE_MIN_POINT_DISTANCE = 1.5;

/** One decimal is ~0.1pt — below what any screen can draw. */
export function roundCoordinate(value: number): number {
  'worklet';
  return Math.round(value * 10) / 10;
}

/**
 * Whether `next` is far enough from `previous` to be worth recording.
 * `previous === null` means "first point of a stroke", which always counts.
 */
export function isFarEnough(
  previous: SignaturePoint | null,
  next: SignaturePoint,
  minimum: number
): boolean {
  'worklet';
  if (previous === null) return true;
  const dx = next.x - previous.x;
  const dy = next.y - previous.y;
  // Squared distance — no sqrt on a path that runs on every touch sample.
  return dx * dx + dy * dy >= minimum * minimum;
}

/**
 * An SVG path for one stroke, smoothed with quadratic midpoints.
 *
 * Straight `L` segments between raw touch samples render as a visibly faceted
 * polyline. The standard fix: each recorded point becomes the CONTROL point of
 * a quadratic curve that ends at the midpoint between it and the next point,
 * so consecutive curves share a tangent and the stroke reads as handwriting.
 *
 * - 0 points -> empty (an empty `d` renders nothing)
 * - 1 point  -> a zero-length line, which `strokeLinecap="round"` draws as the
 *               dot a tap should leave
 * - 2 points -> a single straight segment; there is no midpoint to curve through
 */
export function signaturePathData(points: SignatureStroke): string {
  'worklet';
  const count = points.length;
  if (count === 0) return '';
  const first = points[0];
  const startX = roundCoordinate(first.x);
  const startY = roundCoordinate(first.y);
  if (count === 1) return `M ${startX} ${startY} L ${startX} ${startY}`;
  let data = `M ${startX} ${startY}`;
  for (let index = 1; index < count - 1; index += 1) {
    const control = points[index];
    const next = points[index + 1];
    data += ` Q ${roundCoordinate(control.x)} ${roundCoordinate(control.y)} ${roundCoordinate(
      (control.x + next.x) / 2
    )} ${roundCoordinate((control.y + next.y) / 2)}`;
  }
  const last = points[count - 1];
  data += ` L ${roundCoordinate(last.x)} ${roundCoordinate(last.y)}`;
  return data;
}

export function hasSignatureInk(strokes: readonly SignatureStroke[]): boolean {
  return strokes.some((stroke) => stroke.length > 0);
}
