import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ role: "owner" as string | undefined }));

vi.mock("@/lib/hooks/use-me", () => ({
  useMe: () => ({ data: state.role ? { role: state.role } : undefined }),
}));
vi.mock("@/lib/hooks/use-loads", () => ({
  useDrivers: () => ({ data: [] }),
}));
vi.mock("@/lib/hooks/use-drivers", () => ({
  useCreateDriver: () => ({ isPending: false, mutate: vi.fn() }),
}));
vi.mock("@/lib/hooks/use-url-state", () => ({
  useUrlState: vi.fn(),
  stringCodec: {},
  nullableStringCodec: {},
  enumCodec: () => ({}),
}));
vi.mock("@/components/driver-profile", () => ({
  DriverProfile: () => React.createElement("div", { "data-testid": "profile" }),
}));
vi.mock("@/components/fleet-selector", () => ({
  FleetSelector: () => React.createElement("div"),
}));

import { DriversSection } from "./drivers-section";

function render(role: string | undefined): string {
  state.role = role;
  return renderToStaticMarkup(React.createElement(DriversSection));
}

beforeEach(() => {
  state.role = "owner";
});

describe("DriversSection role-mirrored create affordance", () => {
  it.each(["owner", "admin", "dispatcher"])(
    "shows Add driver to %s",
    (role) => {
      expect(render(role)).toContain("Add driver");
    }
  );

  it.each(["accountant", "driver", "readonly", undefined])(
    "shows a read-only rail and no Add driver to %s",
    (role) => {
      const html = render(role);
      expect(html).toContain("Read-only");
      expect(html).not.toContain("Add driver");
    }
  );
});
