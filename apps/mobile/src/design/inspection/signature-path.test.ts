import { describe, expect, it } from 'vitest';
import {
  SIGNATURE_MIN_POINT_DISTANCE,
  SIGNATURE_STROKE_WIDTH,
  hasSignatureInk,
  isFarEnough,
  roundCoordinate,
  signaturePathData,
  type SignaturePoint,
} from './signature-path';

describe('roundCoordinate', () => {
  it('keeps one decimal — below what a screen can draw', () => {
    expect(roundCoordinate(12.34)).toBe(12.3);
    expect(roundCoordinate(12.35)).toBe(12.4);
    expect(roundCoordinate(-0.04)).toBe(-0);
  });
});

describe('isFarEnough', () => {
  it('always accepts the first point of a stroke', () => {
    expect(isFarEnough(null, { x: 0, y: 0 }, SIGNATURE_MIN_POINT_DISTANCE)).toBe(true);
  });

  it('drops samples closer than the minimum', () => {
    const previous = { x: 10, y: 10 };
    expect(isFarEnough(previous, { x: 10.5, y: 10 }, 1.5)).toBe(false);
    expect(isFarEnough(previous, { x: 11, y: 11 }, 1.5)).toBe(false);
  });

  it('keeps samples at or beyond the minimum, on either axis and diagonally', () => {
    const previous = { x: 10, y: 10 };
    expect(isFarEnough(previous, { x: 11.5, y: 10 }, 1.5)).toBe(true);
    expect(isFarEnough(previous, { x: 10, y: 8.5 }, 1.5)).toBe(true);
    // 3-4-5 triangle: distance 5, comfortably past 1.5.
    expect(isFarEnough(previous, { x: 13, y: 14 }, 1.5)).toBe(true);
  });

  it('measures true distance, not per-axis distance', () => {
    // Each axis moves 1 (under the minimum) but the point is 1.41 away, still
    // under 1.5 — a per-axis filter would have accepted this.
    expect(isFarEnough({ x: 0, y: 0 }, { x: 1, y: 1 }, 1.5)).toBe(false);
    expect(isFarEnough({ x: 0, y: 0 }, { x: 1.1, y: 1.1 }, 1.5)).toBe(true);
  });
});

describe('signaturePathData', () => {
  it('renders nothing for an empty stroke', () => {
    expect(signaturePathData([])).toBe('');
  });

  it('renders a single tap as a zero-length line — a round-capped dot', () => {
    expect(signaturePathData([{ x: 4, y: 5 }])).toBe('M 4 5 L 4 5');
  });

  it('renders two points as one straight segment — there is no midpoint to curve through', () => {
    expect(signaturePathData([{ x: 0, y: 0 }, { x: 10, y: 20 }])).toBe('M 0 0 L 10 20');
  });

  it('smooths interior points into quadratics through the midpoints', () => {
    const points: SignaturePoint[] = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 20, y: 10 },
      { x: 30, y: 10 },
    ];
    // Each interior point is the CONTROL point; each curve ENDS at the midpoint
    // between it and the next point, so consecutive curves share a tangent.
    expect(signaturePathData(points)).toBe('M 0 0 Q 10 0 15 5 Q 20 10 25 10 L 30 10');
  });

  it('never emits an L between interior points — a faceted polyline is the defect this replaced', () => {
    const points = Array.from({ length: 12 }, (_, index) => ({
      x: index * 3,
      y: Math.sin(index) * 10,
    }));
    const data = signaturePathData(points);
    expect(data.startsWith('M ')).toBe(true);
    expect(data.match(/ L /g)).toHaveLength(1);
    expect(data.match(/ Q /g)).toHaveLength(points.length - 2);
  });

  it('rounds every coordinate it emits', () => {
    const data = signaturePathData([
      { x: 0.123456, y: 9.987654 },
      { x: 1.111111, y: 2.222222 },
    ]);
    expect(data).toBe('M 0.1 10 L 1.1 2.2');
  });
});

describe('hasSignatureInk', () => {
  it('is false for no strokes and for empty strokes', () => {
    expect(hasSignatureInk([])).toBe(false);
    expect(hasSignatureInk([[]])).toBe(false);
  });

  it('is true as soon as one stroke carries a point', () => {
    expect(hasSignatureInk([[], [{ x: 1, y: 1 }]])).toBe(true);
  });
});

describe('the pen weight is a token, not a literal at the call site', () => {
  it('is the ~3pt stroke the rebuild specified', () => {
    expect(SIGNATURE_STROKE_WIDTH).toBe(3);
  });
});
