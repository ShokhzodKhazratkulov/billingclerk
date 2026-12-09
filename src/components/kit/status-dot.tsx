"use client";

/**
 * R4 (color contract, web parity pass) — status as PUNCTUATION, not a filled
 * chip. The web twin of apps/mobile/src/design/mobile-components.tsx
 * StatusIndicator's `appearance="dot"` grammar (read there, not edited here):
 * a small round dot carries the status color; the label stays plain text.
 *
 * One deliberate divergence from the mobile component: mobile colors BOTH
 * the dot and the label text with the tone's ink color. Here the label is
 * ALWAYS `text-muted-foreground` — never tinted, never full ink — so the dot
 * is the only carrier of color. Two reasons: (1) the color contract's own
 * words — "Status is a tiny dot + muted text by default" — read as two
 * independent clauses, dot-colored AND text-muted, not text-colored; (2) a
 * row of colored status TEXT re-creates exactly the "whole vocabulary is
 * un-demoted" problem this component exists to fix, just moved from
 * background-fill to text-fill. Rationing the signal to one 6px dot per row
 * is the point.
 *
 * WHICH VARIANT GETS A COLORED DOT VS A NEUTRAL ONE is decided in
 * src/lib/status-colors.ts, not here — this component is a dumb renderer for
 * whichever StatusVariant it's handed. See that file's doc comments for the
 * ruling (short version: color is rationed to states that need the user —
 * Overdue, a dead/cancelled/voided load, a paid/settled terminal-good state,
 * an in-flight channel; a normal DEFAULT state like Pending/Draft now maps to
 * "neutral" so it renders a plain gray dot, not amber).
 *
 * CONTRAST ARITHMETIC (WCAG 1.4.11 non-text contrast, >= 3:1 required — the
 * dot is a small graphical object, not text). Formula: standard relative
 * luminance -> (L1+0.05)/(L2+0.05), L1 the lighter of the pair. Foreground
 * hexes are the --haulspan-semantic-color-feedback-*-base tokens (and
 * text-secondary for neutral/muted-foreground) read directly from
 * src/app/generated-brand-tokens.css; background hexes are the two surfaces
 * a dot actually sits on in this tree — --card/--surface-raised (table rows,
 * drawer) and --background/--surface-canvas (page ground, kanban column
 * dots via loadStatusAccentClass's sibling treatment) — plus --surface-header
 * for the kanban column-header row. All ratios computed with the arithmetic
 * above (verified with a throwaway script against these exact hex pairs):
 *
 * LIGHT theme (bg-success #1F7A55 / bg-warning #9F530B / bg-danger #B83A43 /
 * bg-info and neutral both #5A6472 — see STATUS_DOT_COLOR_CLASS):
 *   success  #1F7A55 on #FFFFFF (card)  5.29:1   on #F6F7F8 (canvas) 4.93:1
 *   warning  #9F530B on #FFFFFF (card)  5.65:1   on #F6F7F8 (canvas) 5.27:1
 *   danger   #B83A43 on #FFFFFF (card)  5.64:1   on #F6F7F8 (canvas) 5.26:1
 *   info/neutral #5A6472 on #FFFFFF     6.00:1   on #F6F7F8          5.59:1
 *
 * DARK theme (bg-success #58C991 / bg-warning #F0AA54 / bg-danger #F27B82 /
 * bg-info and neutral both #A9B1BB — again one value):
 *   success  #58C991 on #0A0C10 (canvas) 9.49:1  #12161D (card/raised + header) 8.79:1  #1A1F27 (elevated) 8.02:1
 *   warning  #F0AA54 on #0A0C10          9.86:1  #12161D (card/header) 9.14:1  #1A1F27 (elevated) 8.34:1
 *   danger   #F27B82 on #0A0C10          7.39:1  #12161D (card/header) 6.85:1  #1A1F27 (elevated) 6.25:1
 *   info/neutral #A9B1BB on #0A0C10      9.03:1  #12161D (card/header) 8.37:1  #1A1F27 (elevated) 7.64:1
 *
 * Worst case across both themes and all three surfaces is light success on
 * canvas at 4.93:1 — still well clear of the 3:1 floor. No variant needs a
 * theme-specific override.
 *
 * These numbers are NOT the guard. Prose cannot redden. `status-dot-contrast.
 * test.ts` re-derives every one of them from src/app/generated-brand-tokens.css
 * at test time, so a token that moves fails the build instead of quietly
 * falsifying this comment — the web equivalent of the mobile contrast gate,
 * which this surface never had.
 */
import * as React from "react";
import { cn } from "@/lib/utils";
import type { StatusVariant } from "@/lib/status-colors";

/**
 * `info` deliberately draws the SAME class as `neutral`. R2 retired info as a
 * hue: --info now aliases feedback-info-base, which resolves to the identical
 * token value as --muted-foreground (#5A6472 light, #A9B1BB dark) with no
 * override anywhere on the tree. Pointing it at `bg-info` would advertise a
 * distinction the pixels do not have. So InTransit and Finalized carry a
 * neutral dot and their LABEL is what tells them apart from Pending and Draft
 * — which is exactly the reference grammar (Numeo puts ZERO status color on
 * load rows). If this ever needs to differ again, info has to earn a hue back
 * in the token file first; `status-dot-contrast.test.ts` asserts the current
 * collapse so a silent divergence cannot slip through.
 */
const STATUS_DOT_COLOR_CLASS: Record<StatusVariant, string> = {
  success: "bg-success",
  info: "bg-muted-foreground",
  warning: "bg-warning",
  error: "bg-danger",
  neutral: "bg-muted-foreground",
};

export interface StatusDotProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant: StatusVariant;
  children: React.ReactNode;
}

/** Dot + muted label. Drop-in shape-compatible with the `<Badge variant={...}>
 *  {label}</Badge>` call sites it replaces (same `variant`/`children`/
 *  `className` props) so repointing a call site is a rename, not a rewrite. */
function StatusDot({ variant, children, className, ...props }: StatusDotProps) {
  return (
    <span
      data-slot="status-dot"
      className={cn("inline-flex w-fit shrink-0 items-center gap-1.5", className)}
      {...props}
    >
      <span
        aria-hidden="true"
        className={cn("size-1.5 shrink-0 rounded-full", STATUS_DOT_COLOR_CLASS[variant])}
      />
      {/* No `truncate`: under Badge the chip fill still signalled state when the
          text clipped, but the label is now the ONLY carrier, so clipping it in
          a fixed-width column (broker-loads-table 130px, billing status 176px)
          would delete the state rather than shorten a redundant chip. */}
      <span className="whitespace-nowrap text-xs font-medium text-muted-foreground">
        {children}
      </span>
    </span>
  );
}

export { StatusDot, STATUS_DOT_COLOR_CLASS };
