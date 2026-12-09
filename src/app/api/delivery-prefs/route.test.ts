import { vi, describe, it, expect, beforeEach } from "vitest";

/**
 * GET/PATCH /api/delivery-prefs — Phase 1a-5 web-settings parity for the
 * three AppConfig-backed toggles (digest / invoiceEmail / statementEmail)
 * the Telegram bot's /settings command already exposes.
 *
 * There is no fourth `dunning` toggle: it and the billing-cron send loop it
 * gated were deleted 2026-08-04 (§23 Decision 3, lever 2, signed).
 *
 * requireRole is mocked to a fixed admin session (mirrors settlements/route.test.ts:
 * the guard ordering isn't what's under test here — the dispatch/re-read shape is).
 * The three read/write helpers are spies so we can assert PATCH dispatches to
 * the correct setter and GET/PATCH both re-read via the same three getters.
 */
const session = { orgId: "org1", role: "admin", email: "admin@tenant.com", userId: "u1" };
const fakeTx = vi.hoisted(() => ({ marker: "delivery-prefs-tx" }));
const logAction = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => unknown) => fn(fakeTx)),
}));
vi.mock("@/lib/telegram/settings", () => ({
  isDigestEnabled: vi.fn(async () => true),
  setDigestEnabled: vi.fn(async () => {}),
}));
vi.mock("@/lib/delivery-prefs", () => ({
  invoiceEmailEnabled: vi.fn(async () => true),
  setInvoiceEmail: vi.fn(async () => {}),
  statementEmailEnabled: vi.fn(async () => true),
  setStatementEmail: vi.fn(async () => {}),
}));

import { NextRequest } from "next/server";
import { GET, PATCH } from "./route";
import { requireRole } from "@/lib/require-role";
import { isDigestEnabled, setDigestEnabled } from "@/lib/telegram/settings";
import {
  invoiceEmailEnabled,
  setInvoiceEmail,
  statementEmailEnabled,
  setStatementEmail,
} from "@/lib/delivery-prefs";

const mockRequireRole = requireRole as unknown as ReturnType<typeof vi.fn>;
const mockIsDigestEnabled = isDigestEnabled as unknown as ReturnType<typeof vi.fn>;
const mockSetDigestEnabled = setDigestEnabled as unknown as ReturnType<typeof vi.fn>;
const mockInvoiceEmailEnabled = invoiceEmailEnabled as unknown as ReturnType<typeof vi.fn>;
const mockSetInvoiceEmail = setInvoiceEmail as unknown as ReturnType<typeof vi.fn>;
const mockStatementEmailEnabled = statementEmailEnabled as unknown as ReturnType<typeof vi.fn>;
const mockSetStatementEmail = setStatementEmail as unknown as ReturnType<typeof vi.fn>;

function patch(body: unknown) {
  return new NextRequest("http://x/api/delivery-prefs", {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireRole.mockImplementation(async () => session);
  mockIsDigestEnabled.mockResolvedValue(true);
  mockInvoiceEmailEnabled.mockResolvedValue(true);
  mockStatementEmailEnabled.mockResolvedValue(true);
});

describe("GET /api/delivery-prefs", () => {
  it("returns the full shape from the read helpers", async () => {
    mockIsDigestEnabled.mockResolvedValue(false);
    mockInvoiceEmailEnabled.mockResolvedValue(true);
    mockStatementEmailEnabled.mockResolvedValue(false);

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ digest: false, invoiceEmail: true, statementEmail: false });
  });

  it("exposes NO dunning key — the opt-in past-due toggle was deleted (§23 lever 2)", async () => {
    // The whole point of the deletion: nothing in this payload can start an
    // unattended broker-chasing email stream, so a reader of this shape cannot
    // be misled about whether the org is draft-only.
    const res = await GET();
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(["digest", "invoiceEmail", "statementEmail"]);
  });

  it("403s when requireRole denies", async () => {
    const { NextResponse } = await import("next/server");
    mockRequireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));

    const res = await GET();
    expect(res.status).toBe(403);
  });
});

describe("PATCH /api/delivery-prefs", () => {
  it("dispatches key=digest to setDigestEnabled and returns the fresh trio", async () => {
    const res = await PATCH(patch({ key: "digest", enabled: false }));
    expect(res.status).toBe(200);
    expect(mockSetDigestEnabled).toHaveBeenCalledWith("org1", false, fakeTx);
    expect(mockSetInvoiceEmail).not.toHaveBeenCalled();
    expect(mockSetStatementEmail).not.toHaveBeenCalled();
    // Re-reads all three after the write (authoritative state, not an echo).
    expect(mockIsDigestEnabled).toHaveBeenCalledWith("org1", fakeTx);
    expect(mockInvoiceEmailEnabled).toHaveBeenCalledWith("org1", fakeTx);
    expect(mockStatementEmailEnabled).toHaveBeenCalledWith("org1", fakeTx);
    expect(logAction).toHaveBeenCalledWith(
      session,
      expect.objectContaining({
        action: "settings.deliveryPreference.update",
        entityId: "digest",
        changes: { before: { digest: true }, after: { digest: true } },
        route: "PATCH /api/delivery-prefs",
      }),
      fakeTx
    );
    const body = await res.json();
    expect(body).toEqual({ digest: true, invoiceEmail: true, statementEmail: true });
  });

  it("dispatches key=invoiceEmail to setInvoiceEmail only", async () => {
    const res = await PATCH(patch({ key: "invoiceEmail", enabled: false }));
    expect(res.status).toBe(200);
    expect(mockSetInvoiceEmail).toHaveBeenCalledWith("org1", false, fakeTx);
    expect(mockSetDigestEnabled).not.toHaveBeenCalled();
    expect(mockSetStatementEmail).not.toHaveBeenCalled();
  });

  it("dispatches key=statementEmail to setStatementEmail only", async () => {
    const res = await PATCH(patch({ key: "statementEmail", enabled: true }));
    expect(res.status).toBe(200);
    expect(mockSetStatementEmail).toHaveBeenCalledWith("org1", true, fakeTx);
    expect(mockSetDigestEnabled).not.toHaveBeenCalled();
    expect(mockSetInvoiceEmail).not.toHaveBeenCalled();
  });

  it('400s on key="dunning" — the deleted toggle is rejected at the schema (§23 lever 2)', async () => {
    // Regression pin: a stale client (or an old Telegram button) must not be able
    // to write the `dunning_emails:<orgId>` AppConfig key back into existence.
    const res = await PATCH(patch({ key: "dunning", enabled: true }));
    expect(res.status).toBe(400);
    expect(mockSetDigestEnabled).not.toHaveBeenCalled();
    expect(mockSetInvoiceEmail).not.toHaveBeenCalled();
    expect(mockSetStatementEmail).not.toHaveBeenCalled();
  });

  it("400s on an invalid key", async () => {
    const res = await PATCH(patch({ key: "bogus", enabled: true }));
    expect(res.status).toBe(400);
    expect(mockSetDigestEnabled).not.toHaveBeenCalled();
    expect(mockSetInvoiceEmail).not.toHaveBeenCalled();
    expect(mockSetStatementEmail).not.toHaveBeenCalled();
  });

  it("400s when enabled is missing/wrong type", async () => {
    const res = await PATCH(patch({ key: "digest", enabled: "yes" }));
    expect(res.status).toBe(400);
  });

  it("403s when requireRole denies", async () => {
    const { NextResponse } = await import("next/server");
    mockRequireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));

    const res = await PATCH(patch({ key: "digest", enabled: true }));
    expect(res.status).toBe(403);
    expect(mockSetDigestEnabled).not.toHaveBeenCalled();
  });
});
