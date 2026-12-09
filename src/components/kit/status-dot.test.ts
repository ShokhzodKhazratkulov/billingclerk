/* eslint-disable react/no-children-prop --
 * MEASURED, not preference: `StatusDotProps` declares `children` REQUIRED, so
 * `createElement(StatusDot, { variant })` with the label passed as a third
 * argument fails `tsc` ("Property 'children' is missing"). The children-as-prop
 * form is the only spelling both gates accept for this component, and these are
 * SSR string assertions, not a rendered tree — there is no child-reconciliation
 * hazard the rule protects against here. (Pre-existing on
 * release/mobile-pti-push-20260812: `npm run lint` was red with these 5 errors
 * before the inbox-program merge; suppressed here so the lint gate is a real
 * signal again.)
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StatusDot } from "./status-dot";
import type { StatusVariant } from "@/lib/status-colors";

/**
 * R4 color-contract fix — the web status-dot grammar. SSR markup assertions
 * (createElement, no JSX) for the same reason button-contract.test.ts uses
 * them: the unit suite runs `environment: "node"` with an `src/**\/*.test.ts`
 * include glob, no jsdom, no .tsx test files.
 *
 * Unlike button-contract.test.ts's KitButton, StatusDotProps declares
 * `children` as a required prop (not optional), so createElement's non-JSX
 * typings reject the rest-arg form here: `createElement(StatusDot, {
 * variant }, "text")` fails to typecheck because the props object is missing
 * the required `children` key (that merge only happens for the JSX
 * transform's own type-checking path, not for a direct `createElement` call).
 * Passing `children` as a props key is therefore the only type-correct call
 * shape for this component, so react/no-children-prop is disabled file-wide.
 */
/* eslint-disable react/no-children-prop -- see file header: StatusDotProps.children is required, so createElement's non-JSX typings only accept it as a props key, not as a rest arg. */
describe("StatusDot", () => {
  const VARIANT_DOT_CLASS: Record<StatusVariant, string> = {
    success: "bg-success",
    // Same class as neutral by design — R2 retired info as a hue. The
    // resolved-hex assertion lives in status-dot-contrast.test.ts.
    info: "bg-muted-foreground",
    warning: "bg-warning",
    error: "bg-danger",
    neutral: "bg-muted-foreground",
  };

  it.each(Object.entries(VARIANT_DOT_CLASS))(
    "renders the %s variant's dot with its own color class, never a fill/background class",
    (variant, dotClass) => {
      const html = renderToStaticMarkup(
        createElement(StatusDot, { variant: variant as StatusVariant, children: "Some Status" })
      );
      expect(html).toContain(dotClass);
      // The whole point of R4: no *-bg utility anywhere in the output — that
      // is the filled-chip look this component replaces.
      expect(html).not.toMatch(/bg-(success|warning|danger|error|info)-bg/);
    }
  );

  it("always renders the label in muted-foreground text, never tinted by variant", () => {
    for (const variant of Object.keys(VARIANT_DOT_CLASS) as StatusVariant[]) {
      const html = renderToStaticMarkup(createElement(StatusDot, { variant, children: "Pending" }));
      expect(html).toContain("text-muted-foreground");
      // Guard the "not colored" half of the rule: no text-success/-warning/
      // -danger/-error/-info class should ever land on the label.
      expect(html).not.toMatch(/text-(success|warning|danger|error|info)\b/);
    }
  });

  it("renders the dot as a 6px (size-1.5) rounded circle", () => {
    const html = renderToStaticMarkup(createElement(StatusDot, { variant: "success", children: "Delivered" }));
    expect(html).toContain("size-1.5");
    expect(html).toContain("rounded-full");
  });

  it("hides the decorative dot from assistive tech (aria-hidden) — the label text is the accessible name", () => {
    const html = renderToStaticMarkup(createElement(StatusDot, { variant: "error", children: "Overdue" }));
    expect(html).toContain('aria-hidden="true"');
  });

  it("passes through className to the outer wrapper for call-site layout tweaks (shrink-0, w-fit, etc.)", () => {
    const html = renderToStaticMarkup(
      createElement(StatusDot, { variant: "neutral", className: "my-marker-class", children: "Pending" })
    );
    expect(html).toContain("my-marker-class");
  });
});
