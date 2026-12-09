import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyConfirmPanelSemantics,
  type ConfirmPanelNode,
} from "@/components/kit/confirm-semantics";

describe("applyConfirmPanelSemantics", () => {
  it("upgrades Ant's focus-trapped panel to a described alertdialog", () => {
    const attributes = new Map<string, string>();
    const panel: ConfirmPanelNode = {
      setAttribute(name, value) {
        attributes.set(name, value);
      },
    };

    applyConfirmPanelSemantics(panel, "confirm-description-7");

    expect(Object.fromEntries(attributes)).toEqual({
      role: "alertdialog",
      "aria-describedby": "confirm-description-7",
    });
  });

  it("accepts Ant's null ref during close/unmount", () => {
    expect(() => applyConfirmPanelSemantics(null, "unused")).not.toThrow();
  });

  it("is wired to Ant's real panel ref without weakening confirmation behavior", () => {
    const adapter = readFileSync(
      resolve(process.cwd(), "src/components/kit/confirm.tsx"),
      "utf8"
    );

    expect(adapter).toContain("panelRef: (node) =>");
    expect(adapter).toContain(
      "applyConfirmPanelSemantics(node, descriptionId)"
    );
    expect(adapter).not.toContain("modalRender:");
    expect(adapter).toContain('autoFocusButton: "cancel"');
    expect(adapter).toContain("trap: true");
    expect(adapter).toContain("focusTriggerAfterClose: true");
    expect(adapter).toContain("keyboard: true");
    expect(adapter).toContain("mask: { enabled: true, closable: false }");
    expect(adapter).toContain("activeRef.current?.settle(false)");
    expect(adapter).toContain("activeRef.current?.destroy()");
  });
});
