import type * as React from "react";

export const tripWorkspaceDrawerBodyStyle = {
  padding: 0,
  paddingTop: "env(safe-area-inset-top, 0px)",
  paddingInlineStart: "env(safe-area-inset-left, 0px)",
  paddingInlineEnd: "env(safe-area-inset-right, 0px)",
  paddingBottom: "env(safe-area-inset-bottom, 0px)",
  overscrollBehavior: "contain",
} satisfies React.CSSProperties;

/**
 * D-2026-0824-3: a Trip dialog must bound itself to the safe-area viewport and
 * scroll only its body, so the title and the primary footer action stay
 * reachable at compact portrait and landscape heights. Every Trip Modal shares
 * this one object rather than re-typing the expression per call site.
 */
export const tripDialogModalStyles = {
  container: {
    display: "flex",
    maxHeight: "calc(100svh - max(0.5rem, env(safe-area-inset-top)) - max(0.5rem, env(safe-area-inset-bottom)))",
    flexDirection: "column",
    overflow: "hidden",
  },
  header: { flex: "0 0 auto" },
  body: { minHeight: 0, flex: "1 1 auto", overflowY: "auto", overscrollBehavior: "contain" },
  footer: { flex: "0 0 auto", paddingBottom: "env(safe-area-inset-bottom)" },
} satisfies Record<string, React.CSSProperties>;

export const tripFreightDrawerBodyStyle = {
  overflowY: "auto",
  padding: 20,
  paddingInlineStart: "max(20px, env(safe-area-inset-left, 0px))",
  paddingInlineEnd: "max(20px, env(safe-area-inset-right, 0px))",
  paddingBottom: "max(20px, env(safe-area-inset-bottom, 0px))",
  overscrollBehavior: "contain",
} satisfies React.CSSProperties;
