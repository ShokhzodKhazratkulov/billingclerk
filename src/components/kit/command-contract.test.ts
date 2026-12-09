import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "./command";

describe("Ant-native Command contract", () => {
  it("composes an Ant input with borderless Ant option actions", () => {
    const html = renderToStaticMarkup(
      createElement(
        Command,
        { label: "Find a driver" },
        createElement(CommandInput, { placeholder: "Find a driver…" }),
        createElement(
          CommandList,
          null,
          createElement(CommandEmpty, null, "No drivers match."),
          createElement(CommandItem, { value: "driver-1" }, "Ada Driver")
        )
      )
    );

    expect(html).toContain("ant-input");
    expect(html).toContain("ant-btn-variant-text");
    expect(html).toContain('role="listbox"');
    expect(html).toContain('role="option"');
    expect(html).toMatch(/id="[^"]+-option-driver-1"/);
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('aria-label="Find a driver"');
    expect(html).not.toContain("cmdk-");
  });

  it("preserves combobox naming, active-option, first-result, and IME contracts", () => {
    const html = renderToStaticMarkup(
      createElement(
        Command,
        { label: "Find a driver" },
        createElement(CommandInput),
        createElement(
          CommandList,
          null,
          createElement(CommandItem, { value: "driver-1" }, "Ada Driver")
        )
      )
    );
    const source = readFileSync(
      resolve(process.cwd(), "src/components/kit/command.tsx"),
      "utf8"
    );

    const combobox = html.match(/<input[^>]*role="combobox"[^>]*>/)?.[0];
    expect(combobox).toContain('aria-label="Find a driver"');
    expect(source).toContain("aria-activedescendant={");
    expect(source).toContain("id={commandOptionId(context.listId, value)}");
    expect(source).toContain("tabIndex={-1}");
    expect(source).toContain("items[0]?.dataset.commandValue ?? null");
    expect(source).toContain("event.nativeEvent.isComposing");
    expect(source).toContain("event.nativeEvent.keyCode === 229");
  });

  it("filters controlled values using option keywords", () => {
    const html = renderToStaticMarkup(
      createElement(
        Command,
        null,
        createElement(CommandInput, {
          value: "team",
          onValueChange: vi.fn(),
        }),
        createElement(
          CommandList,
          null,
          createElement(
            CommandItem,
            { value: "driver-1", keywords: ["Ada", "Team"] },
            "Ada Driver"
          ),
          createElement(
            CommandItem,
            { value: "driver-2", keywords: ["Grace", "Owner"] },
            "Grace Driver"
          )
        )
      )
    );

    expect(html).toContain('data-command-value="driver-1"');
    const hiddenOption = html.match(
      /<button[^>]*data-command-value="driver-2"[^>]*>/
    )?.[0];
    expect(hiddenOption).toContain('hidden=""');
  });
});
