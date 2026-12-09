import { readFileSync } from "node:fs";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  activateAsChildFromKeyboard,
} from "./dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
  popoverPlacement,
} from "./popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "./tooltip";

function render(element: ReactElement): string {
  return renderToStaticMarkup(element);
}

describe("Ant Design selection adapter contracts", () => {
  it("maps compound Select options to an Ant listbox trigger", () => {
    const html = render(
      createElement(
        Select,
        { value: "beta" },
        createElement(
          SelectTrigger,
          { "aria-label": "Carrier" },
          createElement(SelectValue, { placeholder: "Choose a carrier" })
        ),
        createElement(
          SelectContent,
          null,
          createElement(SelectItem, { value: "alpha" }, "Alpha"),
          createElement(SelectItem, { value: "beta" }, "Beta")
        )
      )
    );

    expect(html).toContain("ant-select");
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-label="Carrier"');
    expect(html).toContain('data-slot="select-trigger"');
    expect(html).toContain("Beta");
  });

  it("keeps real tab and tabpanel relationships on Ant Tabs", () => {
    const html = render(
      createElement(
        Tabs,
        { value: "jobs" },
        createElement(
          TabsList,
          { variant: "pill" },
          createElement(TabsTrigger, { value: "jobs" }, "Jobs"),
          createElement(TabsTrigger, { value: "activity" }, "Activity")
        ),
        createElement(
          TabsContent,
          { value: "jobs" },
          "Current jobs"
        ),
        createElement(
          TabsContent,
          { value: "activity" },
          "Recorded activity"
        )
      )
    );

    expect(html).toContain("ant-tabs");
    expect(html).toContain('role="tablist"');
    expect(html).toContain('role="tab"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('aria-controls=');
    expect(html).toContain('role="tabpanel"');
    expect(html).toContain('aria-labelledby=');
  });

  it("keeps tooltip content descriptive and the trigger addressable", () => {
    const html = render(
      createElement(
        TooltipProvider,
        { delayDuration: 150 },
        createElement(
          Tooltip,
          { open: true },
          createElement(
            TooltipTrigger,
            { asChild: true },
            createElement("button", { type: "button" }, "Copy")
          ),
          createElement(TooltipContent, null, "Copy load number")
        )
      )
    );

    expect(html).toContain('data-slot="tooltip-trigger"');
    expect(html).toContain('aria-describedby=');
    expect(html).toContain("Copy");
  });

  it("keeps menu and dialog trigger semantics before their portals open", () => {
    const menuHtml = render(
      createElement(
        DropdownMenu,
        null,
        createElement(
          DropdownMenuTrigger,
          { "aria-label": "Actions" },
          "Actions"
        ),
        createElement(
          DropdownMenuContent,
          { align: "end" },
          createElement(DropdownMenuItem, null, "Archive")
        )
      )
    );
    expect(menuHtml).toContain('aria-haspopup="menu"');
    expect(menuHtml).toContain('aria-expanded="false"');
    expect(menuHtml).toContain('data-slot="dropdown-menu-trigger"');

    const popoverHtml = render(
      createElement(
        Popover,
        null,
        createElement(PopoverTrigger, null, "Filters"),
        createElement(
          PopoverContent,
          { "aria-label": "Load filters" },
          createElement("input", { "aria-label": "Search filters" })
        )
      )
    );
    expect(popoverHtml).toContain('aria-haspopup="dialog"');
    expect(popoverHtml).toContain('aria-expanded="false"');
    expect(popoverHtml).toContain('aria-controls="popover-');
  });

  it("maps every supported popover side/alignment to a valid Ant placement", () => {
    expect(popoverPlacement("top", "start")).toBe("topLeft");
    expect(popoverPlacement("top", "center")).toBe("top");
    expect(popoverPlacement("bottom", "end")).toBe("bottomRight");
    expect(popoverPlacement("left", "start")).toBe("leftTop");
    expect(popoverPlacement("right", "end")).toBe("rightBottom");
  });

  it("forwards rc-menu keyboard activation to an asChild link", () => {
    const click = vi.fn();
    const querySelector = vi.fn(() => ({ click }));
    expect(
      activateAsChildFromKeyboard({
        type: "keydown",
        currentTarget: { querySelector } as unknown as EventTarget,
      })
    ).toBe(true);
    expect(querySelector).toHaveBeenCalledWith("[data-dropdown-menu-as-child]");
    expect(click).toHaveBeenCalledOnce();
    expect(
      activateAsChildFromKeyboard({
        type: "click",
        currentTarget: { querySelector } as unknown as EventTarget,
      })
    ).toBe(false);
  });
});

describe("selection adapter source boundaries", () => {
  it("uses Ant/native client substrates without legacy or server imports", () => {
    for (const file of [
      "select.tsx",
      "tooltip.tsx",
      "tabs.tsx",
      "dropdown-menu.tsx",
      "popover.tsx",
    ]) {
      const source = readFileSync(
        new URL(file, new URL("./", import.meta.url)),
        "utf8"
      );
      expect(source).not.toMatch(/from ["']radix-ui["']/);
      expect(source).not.toContain("class-variance-authority");
      expect(source).not.toContain("@/components/ui/");
      expect(source).not.toMatch(/@\/lib\/(db|with-org|qbo)/);
    }

    const popoverSource = readFileSync(
      new URL("popover.tsx", new URL("./", import.meta.url)),
      "utf8"
    );
    const selectSource = readFileSync(
      new URL("select.tsx", new URL("./", import.meta.url)),
      "utf8"
    );
    expect(selectSource).toContain('transitionName=""');
    expect(popoverSource).toContain("Dropdown as AntdDropdown");
    expect(popoverSource).not.toContain("Modal as AntdModal");
    expect(popoverSource).not.toContain("Popover as AntdPopover");
  });

  it("lets Ant derive nested overlay z-index from the parent modal context", () => {
    for (const file of [
      "select.tsx",
      "tooltip.tsx",
      "dropdown-menu.tsx",
      "popover.tsx",
    ]) {
      const source = readFileSync(
        new URL(file, new URL("./", import.meta.url)),
        "utf8"
      );
      expect(source).not.toMatch(/zIndex:\s*145|zIndex=\{145\}|z-\[145\]/);
    }
  });

  it("closes asChild navigation items even when Next Link prevents the DOM event", () => {
    const source = readFileSync(
      new URL("dropdown-menu.tsx", new URL("./", import.meta.url)),
      "utf8"
    );
    expect(source).toContain("if (asChild) context.closeMenu()");
    expect(source).not.toContain("popupRender={(originNode)");
  });
});
