import { DEFAULT_PTI_POLICY } from "@/lib/pti-policy-contract";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn(), mutation: vi.fn() }));
vi.mock("@/lib/hooks/use-pti-settings", () => ({
  usePtiSettings: mocks.query, useUpdatePtiSettings: mocks.mutation,
}));

vi.mock("./pti-location-reviews", () => ({ PtiLocationReviews: () => null }));

import { PtiSettingsSection } from "./pti-settings-section";

const query = {
  data: { policy: DEFAULT_PTI_POLICY, requireDefectPhoto: true, invalidKeys: [] }, isLoading: false, isError: false, error: null,
};
const mutation = { mutate: vi.fn(), isPending: false, isError: false, isSuccess: false, error: null };
const render = () => renderToStaticMarkup(React.createElement(PtiSettingsSection));

beforeEach(() => {
  mocks.query.mockReturnValue(query);
  mocks.mutation.mockReturnValue(mutation);
});

describe("PTI policy settings feedback", () => {
  it("describes every severity and gives the switch an accessible name and description", () => {
    const html = render();
    expect(html).toContain('aria-label="Require a photo for every defect"');
    expect(html).toContain("aria-describedby=");
    expect(html).toContain("Applies to every severity.");
    expect(html).toContain('aria-checked="true"');
  });

  it("disables edits and names a failed read instead of inventing an editable default", () => {
    mocks.query.mockReturnValue({ ...query, data: undefined, isError: true, error: new Error("Policy unavailable") });
    const html = render();
    expect(html).toContain('disabled=""');
    expect(html).toContain("Policy unavailable");
    expect(html).toContain('role="alert"');
  });

  it("makes a corrupt saved policy visible with its restrictive behavior", () => {
    mocks.query.mockReturnValue({ ...query, data: { policy: DEFAULT_PTI_POLICY, requireDefectPhoto: true, invalidKeys: ["pti.requireDefectPhoto"] } });
    expect(render()).toContain("The saved photo policy is invalid. Defect photos remain required.");
  });

  it("keeps a refused save visible in the section", () => {
    mocks.mutation.mockReturnValue({ ...mutation, isError: true, error: new Error("Forbidden") });
    const html = render();
    expect(html).toContain("The photo policy was not saved. Forbidden");
    expect(html).not.toContain("Inspection settings saved.");
  });
});
