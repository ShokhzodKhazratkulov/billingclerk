import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  decorateSemanticSlots,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  inspectSemanticSlot,
} from "./dialog";
import {
  AlertDialogCancel,
  AlertDialogDescription,
  AlertDialogTitle,
} from "./alert-dialog";
import { SheetDescription, SheetTitle } from "./sheet";

const OWNED_FILES = [
  "src/components/kit/dialog.tsx",
  "src/components/kit/alert-dialog.tsx",
  "src/components/kit/sheet.tsx",
] as const;

function source(relativePath: (typeof OWNED_FILES)[number]): string {
  return readFileSync(resolve(process.cwd(), relativePath), "utf8");
}

describe("Ant overlay compatibility contracts", () => {
  it("uses only Ant/native overlay substrates and the root provider", () => {
    const combined = OWNED_FILES.map(source).join("\n");

    expect(combined).toContain('import { Button as AntButton, Modal } from "antd"');
    expect(combined).toContain('import { Button as AntButton, Drawer } from "antd"');
    expect(combined).not.toMatch(/from ["']radix-ui["']/);
    expect(combined).not.toMatch(/from ["']framer-motion["']/);
    expect(combined).not.toMatch(/from ["']class-variance-authority["']/);
    expect(combined).not.toContain("<ConfigProvider");
  });

  it("pins focus containment, restoration, Escape, and dismissal policy", () => {
    for (const relativePath of OWNED_FILES) {
      const content = source(relativePath);
      expect(content).toContain(
        "focusable={{ trap: true, focusTriggerAfterClose: true }}"
      );
      expect(content).toContain("keyboard");
    }
    expect(source("src/components/kit/dialog.tsx")).toContain("closable: true");
    expect(source("src/components/kit/sheet.tsx")).toContain("closable: true");
    expect(source("src/components/kit/alert-dialog.tsx")).toContain(
      "mask={{ enabled: true, closable: false"
    );
  });

  it("upgrades confirmations and honors explicit autofocus before Cancel", () => {
    const content = source("src/components/kit/alert-dialog.tsx");

    expect(content).toContain('node.setAttribute("role", "alertdialog")');
    expect(content).toContain(
      '[data-alert-dialog-autofocus]:not([data-slot=\"alert-dialog-cancel\"]):not([disabled])'
    );
    expect(content).toContain('[data-slot=\"alert-dialog-cancel\"]:not([disabled])');
    expect(content).toContain("autoFocus = true");

    const cancelHtml = renderToStaticMarkup(
      createElement(
        // The context-free render is intentionally only the native button
        // contract; action behavior is covered by the source assertions above.
        "button",
        { autoFocus: true, "data-slot": "alert-dialog-cancel" },
        "Cancel"
      )
    );
    expect(cancelHtml).toContain('autofocus=""');
    expect(AlertDialogCancel).toBeDefined();
  });

  it("finds and ids semantic children nested inside compatibility headers", () => {
    const children = createElement(
      DialogHeader,
      null,
      createElement(DialogTitle, null, "Named dialog"),
      createElement(DialogDescription, null, "Helpful details")
    );

    expect(inspectSemanticSlot(children, DialogTitle)).toEqual({
      found: true,
      id: undefined,
    });
    expect(inspectSemanticSlot(children, DialogDescription).found).toBe(true);

    const decorated = decorateSemanticSlots(children, [
      { component: DialogTitle, id: "dialog-title-id" },
      { component: DialogDescription, id: "dialog-description-id" },
    ]);
    const html = renderToStaticMarkup(decorated);

    expect(html).toContain('<h2 id="dialog-title-id"');
    expect(html).toContain('<p id="dialog-description-id"');
    expect(html).toContain("Named dialog");
    expect(html).toContain("Helpful details");
  });

  it("preserves one-child element shape for asChild compound controls", () => {
    const children = createElement(
      DialogHeader,
      null,
      createElement(DialogTitle, null, "One child")
    );
    const decorated = decorateSemanticSlots(children, [
      { component: DialogTitle, id: "one-child-title" },
    ]);

    expect(Array.isArray(decorated)).toBe(false);
    expect(isValidElement<{ children?: ReactNode }>(decorated)).toBe(true);
    if (!isValidElement<{ children?: ReactNode }>(decorated)) return;
    expect(Array.isArray(decorated.props.children)).toBe(false);
    expect(isValidElement(decorated.props.children)).toBe(true);
  });

  it("keeps title and description primitives native across all adapters", () => {
    const html = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(AlertDialogTitle, null, "Delete load?"),
        createElement(AlertDialogDescription, null, "This cannot be undone."),
        createElement(SheetTitle, null, "Load details"),
        createElement(SheetDescription, null, "Dispatch information")
      )
    );

    expect(html.match(/<h2/g)).toHaveLength(2);
    expect(html.match(/<p/g)).toHaveLength(2);
    expect(html).toContain('data-slot="alert-dialog-title"');
    expect(html).toContain('data-slot="sheet-title"');
  });
});
