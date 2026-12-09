/**
 * HS-6: the Trip drawer's "Plan" tab only exists while `trip.status ===
 * "Planning"`. A user standing on Plan who clicks "Mark ready" unmounts the
 * active trigger, and the uncontrolled Tabs primitive kept forwarding the dead
 * value as Ant's `activeKey` — Ant then renders an empty content region, which
 * is the blank panel the live UAT saw.
 *
 * These assertions are red on the pre-fix primitive: the tabs body holder
 * renders with NO children and every trigger reports `aria-selected="false"`.
 */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  resolveTabsActiveValue,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "./tabs";

function tabsTree(props: { defaultValue?: string; value?: string }) {
  return createElement(
    Tabs,
    props,
    createElement(
      TabsList,
      null,
      createElement(TabsTrigger, { value: "route" }, "Route"),
      createElement(TabsTrigger, { value: "summary" }, "Summary")
    ),
    createElement(TabsContent, { value: "route" }, "ROUTE-PANEL"),
    createElement(TabsContent, { value: "summary" }, "SUMMARY-PANEL")
  );
}

describe("Tabs active-value reconciliation", () => {
  it("falls back to the first live trigger when the active trigger is gone", () => {
    // `defaultValue: "plan"` reproduces exactly the state the live sequence
    // leaves behind — the uncontrolled value the user selected ("plan") with
    // that trigger no longer present among the rendered triggers.
    const html = renderToString(tabsTree({ defaultValue: "plan" }));

    expect(html).toContain('aria-selected="true"');
    expect(html).toContain("ROUTE-PANEL");
    expect(html).not.toContain("ant-tabs-body ant-tabs-body-top\"></div>");
  });

  it("keeps a still-present active trigger selected", () => {
    const html = renderToString(tabsTree({ defaultValue: "summary" }));

    expect(html).toContain("SUMMARY-PANEL");
    expect(html).not.toContain("ROUTE-PANEL");
  });

  it("leaves controlled callers to own their own recovery", () => {
    // /jobs and /settings drive `value` from the URL; the primitive must not
    // silently rewrite an owner's value (it resets its own state instead).
    const html = renderToString(tabsTree({ value: "plan" }));

    expect(html).not.toContain('aria-selected="true"');
  });

  it("reconciles the select-then-unmount sequence", () => {
    const all = ["route", "plan", "summary"];
    expect(resolveTabsActiveValue(undefined, all)).toBe("route");
    // user activates the Plan tab
    expect(resolveTabsActiveValue("plan", all)).toBe("plan");
    // "Mark ready" flips the status and the Plan trigger unmounts
    expect(resolveTabsActiveValue("plan", ["route", "summary"])).toBe("route");
    // no triggers at all stays undefined rather than inventing a key
    expect(resolveTabsActiveValue("plan", [])).toBeUndefined();
  });
});
