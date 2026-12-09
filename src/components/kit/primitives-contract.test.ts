import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  Avatar,
  AvatarFallback,
  AvatarImage,
  AvatarWithInitials,
} from "./avatar";
import { Badge, type BadgeVariant } from "./badge";
import { Card } from "./card";
import { Checkbox } from "./checkbox";
import { Input, inputVariants } from "./input";
import { Label } from "./label";
import { Progress } from "./progress";
import { RadioGroup, RadioGroupItem } from "./radio-group";
import { Separator } from "./separator";
import { Skeleton } from "./skeleton";
import { Switch } from "./switch";
import { Textarea } from "./textarea";

function render(element: ReactElement): string {
  return renderToStaticMarkup(element);
}

function rootClassList(html: string): string[] {
  const match = html.match(/class="([^"]*)"/);
  if (!match) throw new Error("rendered markup carries no root class attribute");
  return match[1].split(/\s+/).filter(Boolean);
}

describe("Ant Design primitive adapter contracts", () => {
  it("keeps avatar image/fallback composition on an Ant Avatar root", () => {
    const html = render(
      createElement(
        Avatar,
        { "aria-label": "Ada Lovelace" },
        createElement(AvatarImage, {
          src: "/ada.png",
          alt: "Ada Lovelace",
        }),
        createElement(AvatarFallback, null, "AL")
      )
    );

    expect(html).toContain("ant-avatar");
    expect(html).toContain('data-slot="avatar"');
    expect(html).toContain('data-slot="avatar-image"');
    expect(html).toContain('alt="Ada Lovelace"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("AL");
  });

  it("keeps deterministic initials available without an image", () => {
    const html = render(
      createElement(AvatarWithInitials, { name: "Ada Lovelace" })
    );
    expect(html).toContain("AL");
    expect(html).toContain('data-slot="avatar-fallback"');
  });

  it("maps badges to Ant Tags and preserves asChild anchor composition", () => {
    const tagHtml = render(
      createElement(Badge, { variant: "success" }, "Paid")
    );
    expect(tagHtml).toContain("ant-tag");
    expect(tagHtml).toContain("ant-tag-success");
    expect(tagHtml).toContain('data-slot="badge"');
    // Tailwind utilities live above Ant's cascade layer. A status utility here
    // would silently replace the AA-checked Ant Tag token pair at runtime.
    expect(tagHtml).not.toContain("bg-success-bg");
    expect(tagHtml).not.toContain("text-success");

    const infoTagHtml = render(
      createElement(Badge, { variant: "info" }, "Invite sent")
    );
    expect(infoTagHtml).toContain("ant-tag-processing");
    expect(infoTagHtml).not.toContain("bg-primary/10");
    expect(infoTagHtml).not.toContain("text-primary");

    const anchorHtml = render(
      createElement(
        Badge,
        { asChild: true, variant: "warning" },
        createElement("a", { href: "/agents" }, "Review")
      )
    );
    expect(anchorHtml.startsWith("<a ")).toBe(true);
    expect(anchorHtml).toContain('href="/agents"');
    expect(anchorHtml).toContain('data-slot="badge"');
    expect(anchorHtml).not.toContain("ant-tag");
    expect(anchorHtml).toContain("bg-warning-bg");
    expect(anchorHtml).toContain("text-warning");
  });

  it.each<BadgeVariant>([
    "default",
    "secondary",
    "neutral",
    "success",
    "warning",
    "error",
    "info",
    "outline",
  ])("lets Ant own every %s badge color pair", (variant) => {
    const html = render(createElement(Badge, { variant }, variant));

    expect(html).toContain("ant-tag");
    expect(html).not.toMatch(
      /\b(?:bg-(?:primary|secondary|muted|success-bg|warning-bg|danger-bg)|text-(?:primary|primary-foreground|secondary-foreground|muted-foreground|success|warning|danger|foreground))\b/
    );
  });

  it("keeps the product Card on an Ant Card root", () => {
    const html = render(createElement(Card, { id: "summary" }, "Summary"));

    expect(html).toContain("ant-card");
    expect(html).toContain('data-slot="card"');
    expect(html).toContain("Summary");
  });

  it("keeps a horizontal inset on the Card root that call sites can still override", () => {
    // The Ant body is `display: contents`, so Ant's own 24px body padding never
    // renders and the root className is the ONLY carrier of a Card's inset.
    // When the px-6 carriers (CardHeader/CardContent/CardFooter) were deleted,
    // every Card that did not declare its own padding rendered flush to the
    // border. This asserts the default inset is back — and stays back.
    const defaults = rootClassList(render(createElement(Card, null, "Summary")));
    expect(defaults).toContain("px-6");
    expect(defaults).toContain("py-6");

    // cn() is twMerge: a call site's own `p-*` REPLACES the default rather than
    // stacking, which is what keeps full-bleed row cards full-bleed.
    const fullBleed = rootClassList(
      render(createElement(Card, { className: "p-0" }, "Rows"))
    );
    expect(fullBleed).toContain("p-0");
    expect(fullBleed).not.toContain("px-6");

    // A bare `py-*` does NOT cancel the horizontal default — the sites that
    // delegate their inset to children must say `px-0` explicitly.
    const verticalOnly = rootClassList(
      render(createElement(Card, { className: "py-0" }, "Rows"))
    );
    expect(verticalOnly).toContain("px-6");

    const tighter = rootClassList(
      render(createElement(Card, { className: "px-4 py-4" }, "Rows"))
    );
    expect(tighter).toContain("px-4");
    expect(tighter).not.toContain("px-6");
  });

  it("exposes indeterminate checkbox state and named form payload", () => {
    const html = render(
      createElement(Checkbox, {
        checked: "indeterminate",
        name: "selectedRows",
        "aria-label": "Select all rows",
      })
    );

    expect(html).toContain("ant-checkbox");
    expect(html).toContain('role="checkbox"');
    expect(html).toContain('aria-checked="mixed"');
    expect(html).toContain('data-state="indeterminate"');
    expect(html).toContain('name="selectedRows"');
    expect(html).toContain('type="checkbox"');
  });

  it("uses one native Ant input for a labelled checkbox", () => {
    const html = render(
      createElement(
        Checkbox,
        { defaultChecked: true, name: "updates" },
        "Send updates"
      )
    );

    expect(html).toContain("ant-checkbox");
    expect(html).toContain("Send updates");
    expect(html.match(/<label/g)).toHaveLength(1);
    expect(html.match(/type="checkbox"/g)).toHaveLength(1);
    expect(html).toContain('data-state="checked"');
  });

  it("keeps native field attributes while rendering Ant inputs", () => {
    const inputHtml = render(
      createElement(Input, {
        id: "email",
        type: "email",
        uiSize: "sm",
        required: true,
        "aria-invalid": true,
      })
    );
    expect(inputHtml).toContain("ant-input");
    expect(inputHtml).toContain('data-slot="input"');
    expect(inputHtml).toContain('data-ui-size="sm"');
    expect(inputHtml).toContain('type="email"');
    expect(inputHtml).toContain("required");
    expect(inputVariants({ uiSize: "lg" })).not.toMatch(
      /(?:^|\s)h-(?:8|9|11)(?:\s|$)/
    );

    const textareaHtml = render(
      createElement(Textarea, { id: "notes", rows: 4, maxLength: 200 })
    );
    expect(textareaHtml).toContain("ant-input");
    expect(textareaHtml).toContain('data-slot="textarea"');
    expect(textareaHtml).toContain('rows="4"');
    expect(textareaHtml).toContain('maxLength="200"');

    const labelHtml = render(
      createElement(Label, { htmlFor: "email" }, "Email")
    );
    expect(labelHtml.startsWith("<label ")).toBe(true);
    expect(labelHtml).toContain('for="email"');
  });

  it("retains progress value/max semantics around the Ant visual", () => {
    const html = render(createElement(Progress, { value: 25, max: 200 }));
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuemax="200"');
    expect(html).toContain('aria-valuenow="25"');
    expect(html).toContain('aria-valuetext="13%"');
    expect(html).toContain('data-state="loading"');
    expect(html).toContain("ant-progress");
  });

  it("keeps value-first radio groups on native Ant radios", () => {
    const html = render(
      createElement(
        RadioGroup,
        { value: "all", name: "refund", required: true },
        createElement(RadioGroupItem, { id: "refund-all", value: "all" }),
        createElement(RadioGroupItem, { id: "refund-none", value: "none" })
      )
    );

    expect(html).toContain('role="radiogroup"');
    expect(html).toContain("ant-radio");
    expect(html).toContain('name="refund"');
    expect(html).toContain('id="refund-all"');
    expect(html).toContain('data-state="checked"');
    expect(html).toContain("required");
  });

  it("distinguishes decorative and semantic separators", () => {
    const decorative = render(createElement(Separator));
    expect(decorative).toContain('role="none"');
    expect(decorative).not.toContain("aria-orientation");

    const semantic = render(
      createElement(Separator, { decorative: false, orientation: "vertical" })
    );
    expect(semantic).toContain('role="separator"');
    expect(semantic).toContain('aria-orientation="vertical"');
  });

  it("announces one-box skeletons while hiding the Ant shimmer", () => {
    const html = render(
      createElement(Skeleton, {
        className: "h-4 w-24",
        "aria-label": "Loading driver",
      })
    );
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-label="Loading driver"');
    expect(html).toContain("ant-skeleton");
    expect(html).toContain('aria-hidden="true"');
  });

  it("maps the boolean switch contract onto Ant Switch", () => {
    const html = render(
      createElement(Switch, {
        checked: true,
        name: "enabled",
        "aria-label": "Enable automation",
      })
    );
    expect(html).toContain("ant-switch");
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('data-state="checked"');
    expect(html).toContain('name="enabled"');
  });
});
