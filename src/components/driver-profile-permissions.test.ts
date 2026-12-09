import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ role: "owner" as string | undefined }));

const driver = {
  id: "driver-1",
  name: "Pat Driver",
  type: "Company Driver",
  status: "Active",
  marginPercent: 20,
  weeklyCarCapacity: 8,
  phone: null,
  email: null,
  address: null,
  hireDate: null,
  licenseNumber: null,
  truckId: null,
  trailerId: null,
  truck: null,
  trailer: null,
  truckNumber: null,
  trailerType: null,
  unitCount: null,
  operableOnly: false,
  notes: null,
};

vi.mock("@/lib/hooks/use-me", () => ({
  useMe: () => ({ data: state.role ? { role: state.role } : undefined }),
}));
vi.mock("@/lib/hooks/use-driver-profile", () => ({
  useDriverProfile: () => ({ data: driver, isLoading: false, error: null, refetch: vi.fn() }),
}));
vi.mock("@/lib/hooks/use-compliance-docs", () => ({
  useComplianceDocs: () => ({ data: [], isLoading: false, error: null }),
}));
// C1/C2: the CDL chip now resolves its lead-days threshold through
// useComplianceSettings (settings-contract's resolver), never the flat
// EXPIRING_SOON_DAYS constant — mocked here since this file's default fixture
// has no CDL currentVersion (the chip's `if` short-circuits on `licenseDays`
// before ever reading this data), same convention as the compliance-docs mock.
vi.mock("@/lib/hooks/use-compliance-settings", () => ({
  useComplianceSettings: () => ({ data: { leadDaysByKey: {}, invalidKeys: [] }, isLoading: false }),
}));
vi.mock("@/lib/hooks/use-drivers", () => ({
  useUpdateDriver: () => ({ isPending: false, mutate: vi.fn() }),
  useDeleteDriver: () => ({ isPending: false, mutate: vi.fn() }),
}));
vi.mock("@/components/kit/confirm", () => ({ useConfirm: () => vi.fn() }));
vi.mock("@/components/kit/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => children,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => children,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => children,
  DropdownMenuItem: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) =>
    React.createElement("div", props, children),
}));
vi.mock("@/components/driver-profile-details", () => ({
  ProfileDetails: () => React.createElement("div", null, "Profile details"),
}));
vi.mock("@/components/driver-documents", () => ({
  DriverDocuments: () => React.createElement("div"),
}));
vi.mock("@/components/driver-telegram", () => ({
  DriverTelegramSection: () => React.createElement("div"),
}));
vi.mock("@/components/driver-activity-feed", () => ({
  ActivityFeed: () => React.createElement("div"),
}));
vi.mock("@/components/fleet-selector", () => ({
  FleetSelector: () => React.createElement("div"),
}));
// ACC-8: the escrow card owns its own query (useEscrow); this test renders
// without a QueryClientProvider, so the card is stubbed like the other children.
vi.mock("@/components/driver-escrow-card", () => ({
  DriverEscrowCard: () => React.createElement("div"),
}));

import { DriverProfile } from "./driver-profile";

function render(role: string | undefined): string {
  state.role = role;
  return renderToStaticMarkup(
    React.createElement(DriverProfile, { driverId: "driver-1" })
  );
}

beforeEach(() => {
  state.role = "owner";
});

describe("DriverProfile role-mirrored actions", () => {
  it.each(["owner", "admin"])("lets %s edit and delete", (role) => {
    const html = render(role);
    expect(html).toContain("Edit");
    expect(html).toContain("Delete driver");
    expect(html).not.toContain("Read-only");
  });

  it("lets a dispatcher edit but does not render delete", () => {
    const html = render("dispatcher");
    expect(html).toContain("Edit");
    expect(html).not.toContain("Delete driver");
    expect(html).not.toContain("Driver actions");
  });

  it.each(["accountant", "driver", "readonly", undefined])(
    "makes the profile visibly read-only for %s",
    (role) => {
      const html = render(role);
      expect(html).toContain("Read-only");
      expect(html).not.toContain("Delete driver");
      expect(html).not.toMatch(/>Edit</);
    }
  );
});
