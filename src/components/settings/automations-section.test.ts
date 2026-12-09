import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  prefs: {
    reconAgent: true,
    verifyAgent: false,
  },
  isLoading: false,
  isError: false,
  isPending: false,
  refetch: vi.fn(),
  mutate: vi.fn(),
}));

vi.mock("@/lib/hooks/use-automation-prefs", () => ({
  useAutomationPrefs: () => ({
    data: state.prefs,
    isLoading: state.isLoading,
    isError: state.isError,
    refetch: state.refetch,
  }),
  useUpdateAutomationPref: () => ({
    isPending: state.isPending,
    mutate: state.mutate,
  }),
}));

import {
  AUTOMATION_ROWS,
  AutomationsSection,
  canManageAutomations,
} from "./automations-section";

function render(role: string | undefined) {
  return renderToStaticMarkup(React.createElement(AutomationsSection, { role }));
}

beforeEach(() => {
  vi.clearAllMocks();
  state.isLoading = false;
  state.isError = false;
  state.isPending = false;
});

describe("AutomationsSection", () => {
  it("renders one switch for every automation and the queue behavior note", () => {
    const html = render("owner");

    expect(AUTOMATION_ROWS.map(({ key }) => key)).toEqual([
      "reconAgent",
      "verifyAgent",
    ]);
    for (const row of AUTOMATION_ROWS) {
      expect(html).toContain(row.title.replaceAll("&", "&amp;"));
    }
    expect(html.match(/role="switch"/g)).toHaveLength(2);
    expect(html).toContain("Pausing stops new automated work; queued jobs still finish.");
    expect(html).not.toContain("disabled=\"\"");
  });

  it.each(["dispatcher", "accountant", "driver", "readonly", undefined])(
    "keeps controls read-only for role %s",
    (role) => {
      expect(canManageAutomations(role)).toBe(false);
      const switches = render(role).match(/<button[^>]*role="switch"[^>]*>/g) ?? [];
      expect(switches).toHaveLength(2);
      expect(switches.every((switchMarkup) => switchMarkup.includes("disabled=\"\""))).toBe(true);
    }
  );

  it.each(["owner", "admin"])("allows the %s role to manage controls", (role) => {
    expect(canManageAutomations(role)).toBe(true);
    expect(render(role)).not.toContain("disabled=\"\"");
  });

  it("temporarily disables owner controls while an update is pending", () => {
    state.isPending = true;
    const switches = render("owner").match(/<button[^>]*role="switch"[^>]*>/g) ?? [];
    expect(switches).toHaveLength(2);
    expect(switches.every((switchMarkup) => switchMarkup.includes("disabled=\"\""))).toBe(true);
  });

  it("renders no writable controls while preferences are loading", () => {
    state.isLoading = true;
    const html = render("owner");
    expect(html).toContain("Loading automations");
    expect(html).not.toContain("role=\"switch\"");
  });

  it("renders a retry instead of switches when preferences fail to load", () => {
    state.isError = true;
    const html = render("owner");
    expect(html).toContain("Automation controls are unavailable.");
    expect(html).toContain("Retry");
    expect(html).not.toContain("role=\"switch\"");
  });
});
