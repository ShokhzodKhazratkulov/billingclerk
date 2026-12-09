import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("BrokerCombobox field semantics", () => {
  it("forwards field identity, required state, and error relationships", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/kit/broker-combobox.tsx"),
      "utf8"
    );
    expect(source).toContain('id={id}');
    expect(source).toContain('required={required}');
    expect(source).toContain('aria-invalid={ariaInvalid}');
    expect(source).toContain('aria-describedby={ariaDescribedBy}');

    const form = readFileSync(
      resolve(process.cwd(), "src/components/ingestion/load-review-form.tsx"),
      "utf8"
    );
    expect(form).toMatch(/<FieldLabel>Customer<\/FieldLabel>[\s\S]*?<FieldControl>[\s\S]*?<BrokerCombobox/);
  });
});
