import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  role: "owner" as string | undefined,
  status: "none" as "none" | "invited" | "connected",
  queryEnabled: undefined as boolean | undefined,
}));

vi.mock("@/lib/hooks/use-me", () => ({
  useMe: () => ({ data: state.role ? { role: state.role } : undefined }),
}));
vi.mock("@/lib/hooks/use-driver-telegram", () => ({
  useDriverTelegramStatus: (
    _driverId: string,
    options?: { enabled?: boolean }
  ) => {
    state.queryEnabled = options?.enabled;
    return {
      data: { status: state.status, telegramLabel: "pat_driver" },
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    };
  },
  useInviteDriver: () => ({ isPending: false, mutate: vi.fn() }),
  useDisconnectDriver: () => ({ isPending: false, mutate: vi.fn() }),
}));
vi.mock("@/components/kit/confirm", () => ({ useConfirm: () => vi.fn() }));

import { DriverTelegramSection } from "./driver-telegram";

function render(role: string | undefined, status = state.status): string {
  state.role = role;
  state.status = status;
  return renderToStaticMarkup(
    React.createElement(DriverTelegramSection, {
      driverId: "driver-1",
      driverName: "Pat Driver",
    })
  );
}

describe("DriverTelegramSection role-mirrored actions", () => {
  it("lets a dispatcher create an invite", () => {
    expect(render("dispatcher", "none")).toContain("Invite to Telegram");
    expect(state.queryEnabled).toBe(true);
  });

  it("lets an admin rotate an invite", () => {
    expect(render("admin", "invited")).toContain("Copy invite link");
  });

  it("lets an owner disconnect a linked driver", () => {
    expect(render("owner", "connected")).toContain("Disconnect");
  });

  it.each(["accountant", "driver", "readonly", undefined])(
    "shows status without mutation controls to %s",
    (role) => {
      const html = render(role, "connected");
      expect(state.queryEnabled).toBe(false);
      expect(html).toContain("Connected");
      expect(html).toContain("Read-only");
      expect(html).not.toContain("Disconnect");
      expect(render(role, "invited")).not.toContain("Copy invite link");
      expect(render(role, "none")).not.toContain("Invite to Telegram");
    }
  );
});
