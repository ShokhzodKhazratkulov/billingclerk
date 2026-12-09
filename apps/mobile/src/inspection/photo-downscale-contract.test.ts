import { describe, expect, it } from 'vitest';
import {
  UPLOAD_JPEG_COMPRESS,
  UPLOAD_MAX_EDGE_PX,
  exceedsUploadThreshold,
  targetResizeWidth,
} from './photo-downscale-contract';

describe('targetResizeWidth', () => {
  it('matches the web capture page budget: max edge 1920, q0.8', () => {
    expect(UPLOAD_MAX_EDGE_PX).toBe(1920);
    expect(UPLOAD_JPEG_COMPRESS).toBe(0.8);
  });

  it('returns null when the long edge is already within budget (landscape)', () => {
    expect(targetResizeWidth(1920, 1080)).toBeNull();
    expect(targetResizeWidth(1600, 1200)).toBeNull();
  });

  it('returns null when the long edge is already within budget (portrait)', () => {
    expect(targetResizeWidth(1080, 1920)).toBeNull();
  });

  it('never upscales a photo smaller than the budget', () => {
    expect(targetResizeWidth(640, 480)).toBeNull();
  });

  it('scales a landscape camera JPEG down to the long-edge cap', () => {
    // A typical modern-iPhone landscape frame: 4032 x 3024.
    expect(targetResizeWidth(4032, 3024)).toBe(1920);
  });

  it('scales a portrait camera JPEG using the SHORT edge as the resize width', () => {
    // 3024 x 4032 portrait: height is the long edge, so the target width is
    // the short edge scaled by the same factor the manipulator will apply to
    // height — resize({ width }) alone must reproduce this.
    const width = targetResizeWidth(3024, 4032);
    expect(width).not.toBeNull();
    // scale = 1920 / 4032; width = round(3024 * scale)
    const scale = 1920 / 4032;
    expect(width).toBe(Math.round(3024 * scale));
    expect(width).toBeLessThan(1920);
  });

  it('respects a caller-supplied maxEdge', () => {
    expect(targetResizeWidth(2000, 1000, 1000)).toBe(1000);
    expect(targetResizeWidth(500, 1000, 1000)).toBeNull();
  });

  it('never returns a width below 1px even for a degenerate maxEdge', () => {
    expect(targetResizeWidth(4032, 3024, 1)).toBeGreaterThanOrEqual(1);
  });

  it('is exact at the boundary: exactly at maxEdge is left alone', () => {
    expect(targetResizeWidth(1920, 1920)).toBeNull();
  });

  it('is exact at the boundary: one pixel over triggers a resize', () => {
    expect(targetResizeWidth(1921, 1921)).not.toBeNull();
  });
});

describe('exceedsUploadThreshold', () => {
  it('is false at and under the threshold', () => {
    expect(exceedsUploadThreshold(4_500_000, 4_500_000)).toBe(false);
    expect(exceedsUploadThreshold(1, 4_500_000)).toBe(false);
  });

  it('is true one byte over the threshold', () => {
    expect(exceedsUploadThreshold(4_500_001, 4_500_000)).toBe(true);
  });
});
