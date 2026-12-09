import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { KitDatePicker, KitDateRangePicker } from "./date-picker";

function render(element: ReactElement): string {
  return renderToStaticMarkup(element);
}

describe("date picker clear contract", () => {
  it("keeps single-date clearing enabled by default and honors false", () => {
    const defaultHtml = render(
      createElement(KitDatePicker, { value: "2026-08-13" })
    );
    const requiredHtml = render(
      createElement(KitDatePicker, {
        value: "2026-08-13",
        allowClear: false,
      })
    );

    expect(defaultHtml).toContain("ant-picker-clear");
    expect(requiredHtml).not.toContain("ant-picker-clear");
  });

  it("keeps range clearing enabled by default and honors false", () => {
    const value = { from: "2026-08-12", to: "2026-08-13" };
    const defaultHtml = render(
      createElement(KitDateRangePicker, { value })
    );
    const requiredHtml = render(
      createElement(KitDateRangePicker, { value, allowClear: false })
    );

    expect(defaultHtml).toContain("ant-picker-clear");
    expect(requiredHtml).not.toContain("ant-picker-clear");
  });

  it("forwards required-field identity and full-width geometry to the real input", () => {
    const html = render(
      createElement(KitDatePicker, {
        id: "settlement-period-start",
        value: "2026-08-08",
        ariaLabel: "Period start",
        "aria-required": "true",
        className: "w-full",
      })
    );

    expect(html).toContain('id="settlement-period-start"');
    expect(html).toContain('aria-label="Period start"');
    expect(html).toContain('aria-required="true"');
    expect(html).toMatch(/class="[^"]*w-full[^"]*"/);
  });
});
