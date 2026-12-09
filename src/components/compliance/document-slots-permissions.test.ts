import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Replaces driver-documents-permissions.test.ts (deleted — its subject,
 * DriverDocuments' legacy CRUD form, is retired, F-2).
 *
 * MEASURED CONSTRAINT, not a shortcut: antd's Drawer does not render its
 * content to static/server HTML regardless of `open` — proven by this repo's
 * own src/components/trips/trip-detail-drawer-ssr.test.ts ("keeps a
 * deep-linked Ant portal closed without server warnings", asserting the
 * output contains no "ant-drawer" markup even when open). DocumentSlotsTable
 * only mounts DocumentVersionDrawer AFTER a click (React state change), which
 * this repo's renderToStaticMarkup convention cannot drive (no jsdom/RTL in
 * this stack — vitest.config.ts environment is "node"). So the write-form's
 * canManage/canArchive gating cannot be observed through a static render of
 * either component, and asserting it here would be a tautology.
 *
 * What THIS file proves instead: DocumentSlotsTable's READ side has no
 * CLIENT-side role gate of its own — it renders identically for every role
 * given the same hook data (the useComplianceDocs mock here never consults
 * `role`), and it never leaks a write affordance of its own (all mutation UI
 * lives inside the drawer, unreached on initial render). The real read GATE
 * is server-side (C2/L2-F2: requireRole(["admin","dispatcher","accountant",
 * "readonly"]) on every compliance GET route, driver excluded) and is proven
 * by each route's own route.test.ts — a "driver" role never reaches this
 * component with real data in production, but this file does not (and
 * cannot, mocking the hook directly) exercise that boundary. The write-permission
 * MIRROR is proven at the pure-function level in driver-permissions.test.ts
 * (canManageComplianceDocuments / canArchiveComplianceSlot); the actual C-2
 * SERVER enforcement is proven by the compliance routes' own route.test.ts
 * files (§8.15: a disallowed role gets 403 and no write runs on the mocked
 * tx) — the same "mirror is never the enforcement" split this repo uses
 * everywhere.
 */
const state = vi.hoisted(() => ({
  role: "owner" as string | undefined,
  slots: [] as Array<Record<string, unknown>>,
}));

const slot = {
  id: "doc_cdl",
  subjectType: "Driver",
  driverId: "driver-1",
  truckId: null,
  trailerId: null,
  docClass: "Document",
  category: "CDL",
  archivedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  currentVersion: {
    id: "v_1",
    issuedOn: null,
    expiresOn: "2027-01-01",
    signedOn: null,
    fileKey: null,
    filename: null,
    documentNumber: null,
    issuingAuthority: null,
    cdlClass: null,
    cdlEndorsements: [],
    notes: null,
    recordedByEmail: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  },
};

vi.mock("@/lib/hooks/use-me", () => ({
  useMe: () => ({ data: state.role ? { role: state.role } : undefined }),
}));
vi.mock("@/lib/hooks/use-compliance-docs", () => ({
  useComplianceDocs: () => ({ data: state.slots, isLoading: false, error: null, refetch: vi.fn() }),
  complianceDocsKeyRoot: ["compliance-docs"],
}));
// C1/C2: DocumentSlotsTable now resolves each row's DQ threshold through
// useComplianceSettings — mocked here with a resolved (non-loading) map so
// this file's read-access assertions are not just testing the skeleton.
vi.mock("@/lib/hooks/use-compliance-settings", () => ({
  useComplianceSettings: () => ({ data: { leadDaysByKey: {}, invalidKeys: [] }, isLoading: false }),
}));
// The drawer is unreachable on an initial static render (mounts only after a
// click), so mocking it away is unnecessary for correctness — but doing so
// keeps this test from depending on antd Drawer internals it can't observe.
vi.mock("./document-version-drawer", () => ({
  DocumentVersionDrawer: () => React.createElement("div", { "data-testid": "drawer" }),
}));

import { DocumentSlotsTable } from "./document-slots-table";

function render(role: string | undefined): string {
  state.role = role;
  return renderToStaticMarkup(
    React.createElement(DocumentSlotsTable, { subject: { type: "Driver", id: "driver-1" } })
  );
}

function renderOrg(): string {
  return renderToStaticMarkup(
    React.createElement(DocumentSlotsTable, { subject: { type: "Org" } })
  );
}

const ROLES = ["owner", "admin", "dispatcher", "accountant", "driver", "readonly", undefined] as const;

beforeEach(() => {
  state.role = "owner";
  state.slots = [slot];
});

describe("DocumentSlotsTable read access — never role-gated (§5.6)", () => {
  it.each(ROLES)("renders the CDL category row identically for role=%s", (role) => {
    const html = render(role);
    expect(html).toContain("CDL");
    expect(html).toContain("Current"); // the DQ badge for a non-expiring current version
  });

  it("never renders a write affordance of its own — all mutation UI lives inside the drawer", () => {
    const html = render("owner");
    expect(html).not.toMatch(/Add document|Archive|Save version/);
  });

  it("the drawer is not mounted before a row is clicked (initial state)", () => {
    const html = render("owner");
    expect(html).not.toContain('data-testid="drawer"');
  });

  it("hides product-owned accident reports in both active and archived Company rows", () => {
    const base = {
      subjectType: "Org",
      driverId: null,
      truckId: null,
      trailerId: null,
      docClass: "Filing",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      currentVersion: null,
    };
    state.slots = [
      { ...base, id: "internal-active", category: "AccidentReport", archivedAt: null },
      { ...base, id: "internal-archived", category: "AccidentReport", archivedAt: "2026-02-01T00:00:00.000Z" },
      { ...base, id: "visible-archived", category: "BOC3", archivedAt: "2026-02-01T00:00:00.000Z" },
    ];

    const html = renderOrg();
    expect(html).not.toContain("Accident police report");
    expect(html).toContain("BOC-3 process agent");
    expect(html).toContain("Archived");
  });
});
