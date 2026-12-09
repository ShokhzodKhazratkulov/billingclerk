import * as React from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TripDetailDrawer } from "./trip-detail-drawer";

vi.mock("@/lib/hooks/use-trip", () => ({
  useTrip: () => ({
    data: undefined,
    error: null,
    isLoading: false,
    refetch: vi.fn(),
  }),
}));

vi.mock("@/lib/hooks/use-me", () => ({
  useMe: () => ({ data: { role: "dispatcher" } }),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("TripDetailDrawer server render", () => {
  it("keeps a deep-linked Ant portal closed without server warnings", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const html = renderToString(
      React.createElement(TripDetailDrawer, {
        tripId: "trip-deep-link",
        onClose: vi.fn(),
      })
    );

    expect(html).not.toContain("ant-drawer");
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});
