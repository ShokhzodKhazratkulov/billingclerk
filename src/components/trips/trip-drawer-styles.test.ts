import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  tripDialogModalStyles,
  tripFreightDrawerBodyStyle,
  tripWorkspaceDrawerBodyStyle,
} from "./trip-drawer-styles";

/** Every Trip Modal that owns a title and a footer action. */
const TRIP_DIALOG_FILES = [
  "src/components/trips/trip-candidate-modal.tsx",
  "src/components/trips/trip-plan-editor.tsx",
  "src/components/trips/trip-lifecycle-actions.tsx",
] as const;

describe("Trip Drawer safe-area styles", () => {
  it("keeps full-workspace content clear of every device inset", () => {
    expect(tripWorkspaceDrawerBodyStyle).toMatchObject({
      paddingTop: "env(safe-area-inset-top, 0px)",
      paddingInlineStart: "env(safe-area-inset-left, 0px)",
      paddingInlineEnd: "env(safe-area-inset-right, 0px)",
      paddingBottom: "env(safe-area-inset-bottom, 0px)",
      overscrollBehavior: "contain",
    });
  });

  it("preserves the freight sheet gutter while honoring side and home-indicator insets", () => {
    expect(tripFreightDrawerBodyStyle).toMatchObject({
      paddingInlineStart: "max(20px, env(safe-area-inset-left, 0px))",
      paddingInlineEnd: "max(20px, env(safe-area-inset-right, 0px))",
      paddingBottom: "max(20px, env(safe-area-inset-bottom, 0px))",
      overscrollBehavior: "contain",
    });
  });

  it("bounds a Trip dialog to the safe-area viewport and scrolls only its body", () => {
    expect(tripDialogModalStyles).toMatchObject({
      container: {
        display: "flex",
        maxHeight:
          "calc(100svh - max(0.5rem, env(safe-area-inset-top)) - max(0.5rem, env(safe-area-inset-bottom)))",
        flexDirection: "column",
        overflow: "hidden",
      },
      header: { flex: "0 0 auto" },
      body: { minHeight: 0, flex: "1 1 auto", overflowY: "auto", overscrollBehavior: "contain" },
      footer: { flex: "0 0 auto", paddingBottom: "env(safe-area-inset-bottom)" },
    });
  });

  it("keeps every titled Trip dialog on the one shared safe-area object", () => {
    for (const relativePath of TRIP_DIALOG_FILES) {
      const source = readFileSync(resolve(process.cwd(), relativePath), "utf8");
      expect(source, relativePath).toContain("styles={tripDialogModalStyles}");
      // A re-inlined copy is how the three dialogs drift apart again.
      expect(source, relativePath).not.toContain("100svh");
    }
  });
});
