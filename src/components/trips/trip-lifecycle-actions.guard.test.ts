import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  new URL("./trip-lifecycle-actions.tsx", import.meta.url),
  "utf8"
);

describe("Trip lifecycle action safety", () => {
  it("never offers destructive cancellation after execution starts", () => {
    expect(source).toContain('trip.status === "Planning"');
    expect(source).toContain('trip.status === "Ready"');
    expect(source).toContain('trip.status === "Released"');
    expect(source).toContain('trip.status === "InProgress" || trip.status === "AllDelivered"');
    expect(source).toContain("Cancellation is locked after a Trip starts");
    expect(source).toContain("active freight cannot lose its execution path");
  });
});

/**
 * A successful closeout turns this Trip read-only WHILE the pay dialog is the
 * thing reporting on that closeout. React reconciles a fragment's static
 * children by position, so the dialog survives the flip only while it holds the
 * SAME child index in both return branches — the `{null}` placeholder exists
 * for exactly that. A future reorder would silently unmount a money dialog
 * mid-completion, with tsc, lint and every render test still green.
 */
describe("Closeout pay dialog mount stability across the read-only flip", () => {
  it("keeps the pay dialog as the LAST child of both return branches", () => {
    const lastChild = [...source.matchAll(/\n\s*\{closeoutPayDialog\}\n\s*<\/>/g)];

    expect(source.match(/\{closeoutPayDialog\}/g)).toHaveLength(2);
    expect(lastChild).toHaveLength(2);
  });

  it("keeps the placeholder holding the LifecycleDialog's slot in the read-only branch", () => {
    const readOnly = source.slice(
      source.indexOf('trip.status === "Completed" ? "Office closeout complete"'),
      source.indexOf("{closeoutPayDialog}", source.indexOf("Office closeout complete"))
    );

    expect(readOnly).toContain("{null}");
    expect(readOnly).toContain("same child index in both branches");
  });

  it("renders the dialog from a single definition, not a copy per branch", () => {
    expect(source.match(/const closeoutPayDialog = \(/g)).toHaveLength(1);
    expect(source).toContain("<TripCloseoutPayNotice");
  });
});
