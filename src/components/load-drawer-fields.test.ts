import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Field, DateField } from "./load-drawer-fields";
import { formatDateUTC } from "@/lib/date-utils";

describe("Load detail field reading state", () => {
  it("keeps a financial value readable without offering an implicit write on blur", () => {
    const commit = vi.fn(async () => {});
    const html = renderToStaticMarkup(React.createElement(Field, { label: "Gross rate ($)", value: "125000.00", type: "number", onCommit: commit }));
    expect(html).toContain("125000.00");
    expect(html).toContain('aria-label="Edit Gross rate ($)"');
    expect(html).not.toContain("<input");
    expect(commit).not.toHaveBeenCalled();
  });

  it("distinguishes missing values from zero and mirrors read-only permission", () => {
    const html = renderToStaticMarkup(React.createElement(Field, { label: "Miles", value: "", disabled: true, onCommit: async () => {} }));
    expect(html).toContain("Not set");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<input");
  });

  it("reads a schedule date with the canonical date formatter", () => {
    const html = renderToStaticMarkup(React.createElement(DateField, { label: "Pickup date", value: "2026-09-07", onCommit: async () => {} }));
    expect(html).toContain(formatDateUTC("2026-09-07"));
    expect(html).toContain('aria-label="Edit Pickup date"');
    expect(html).not.toContain("<input");
  });
});
