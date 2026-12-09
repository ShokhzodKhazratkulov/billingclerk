/**
 * Shared AR-aging bucket colors + a pure segment-layout helper, so every
 * aging-bar surface in the app (dashboard ArAgingBar, Customers/AR "Aging"
 * column) reads as ONE visual system instead of re-hardcoding fills per call
 * site. Pure/zero-server-import (C-8): safe to import from "use client"
 * components AND plain unit tests.
 *
 * Colors mirror ar-aging-bar.tsx's SEGMENTS exactly — that component defined
 * them first; this module is the single source now, and ar-aging-bar.tsx
 * imports from here instead of re-declaring its own copies.
 */

export type AgingBucketKey = "current" | "d31_60" | "d61_90" | "d90plus";

export interface AgingBucketMeta {
  key: AgingBucketKey;
  /** Short label for compact displays (table cells, legends). */
  label: string;
  /** CSS color (raw `var(--token, fallback)` string or literal) — resolved
   *  live by the browser, so dark-mode retints with zero JS (see ar-aging-bar). */
  color: string;
}

export const AGING_BUCKETS: AgingBucketMeta[] = [
  { key: "current", label: "0-30", color: "var(--muted-foreground, #71717a)" },
  { key: "d31_60", label: "31-60", color: "var(--warning-fill, #d97706)" },
  { key: "d61_90", label: "61-90", color: "oklch(0.65 0.19 45)" }, // orange — concrete per spec (no token)
  { key: "d90plus", label: "90+", color: "var(--danger-fill, #dc2626)" },
];

export type AgingBucketAmounts = Record<AgingBucketKey, number>;

export interface AgingSegment extends AgingBucketMeta {
  /** Cents in this bucket. */
  cents: number;
  /** Width of this segment as a percentage (0-100) of the non-zero total,
   *  for a proportional stacked mini-bar. 0 when the bucket is empty or the
   *  total across all buckets is 0. */
  widthPct: number;
}

/**
 * Pure derivation for a compact stacked aging bar: proportional widths per
 * bucket + only the non-zero buckets (for a text legend that doesn't pad out
 * with "$0.00" entries). Never mutates `amounts`. Widths sum to exactly 100
 * when total > 0 (float rounding aside) — the LAST non-zero bucket absorbs
 * remainder implicitly via percentage math (visual bar, not money — no
 * splitCents precision requirement here).
 */
export function agingSegments(amounts: AgingBucketAmounts): {
  segments: AgingSegment[];
  visible: AgingSegment[];
  total: number;
} {
  const total = AGING_BUCKETS.reduce((s, b) => s + (amounts[b.key] || 0), 0);
  const segments: AgingSegment[] = AGING_BUCKETS.map((b) => {
    const cents = amounts[b.key] || 0;
    return {
      ...b,
      cents,
      widthPct: total > 0 ? (cents / total) * 100 : 0,
    };
  });
  return { segments, visible: segments.filter((s) => s.cents > 0), total };
}
