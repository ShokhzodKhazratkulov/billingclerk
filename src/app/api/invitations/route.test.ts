import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  userFindUnique: vi.fn(),
  membershipFindFirst: vi.fn(),
  invitationUpsert: vi.fn(),
  invitationFindMany: vi.fn(),
  driverFindUnique: vi.fn(),
  linkedDriverMember: vi.fn(),
  logAction: vi.fn(),
  sendEmail: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  default: {
    user: { findUnique: mocks.userFindUnique },
    userOrganization: { findFirst: mocks.membershipFindFirst },
    invitation: { upsert: mocks.invitationUpsert, findMany: mocks.invitationFindMany },
  },
}));

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/audit", () => ({ logAction: mocks.logAction }));
vi.mock("@/lib/email", () => ({ sendEmail: mocks.sendEmail }));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn((_orgId: string, work: (tx: unknown) => unknown) =>
    work({ driver: { findUnique: mocks.driverFindUnique }, userOrganization: { findFirst: mocks.linkedDriverMember } })
  ),
}));

import { GET, POST } from "./route";

const org = {
  orgId: "org-pilot",
  role: "owner",
  email: "owner@example.com",
  userId: "owner-user",
};

function request(body: unknown) {
  return new NextRequest("http://local.test/api/invitations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(org);
  mocks.userFindUnique.mockResolvedValue(null);
  mocks.membershipFindFirst.mockResolvedValue(null);
  mocks.driverFindUnique.mockResolvedValue({ status: "Active" });
  mocks.linkedDriverMember.mockResolvedValue(null);
  mocks.invitationUpsert.mockImplementation(({ create }: { create: object }) =>
    Promise.resolve({ id: "invite-1", ...create })
  );
  mocks.sendEmail.mockResolvedValue({ ok: true });
  mocks.logAction.mockResolvedValue(undefined);
});

describe("POST /api/invitations driver identity", () => {
  it("creates a usable link without entering the email transport", async () => {
    const response = await POST(request({ email: "driver@example.com", role: "driver", driverId: "driver-marcus", delivery: "link" }));
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result).toMatchObject({ emailed: false, delivery: "link", driverId: "driver-marcus" });
    expect(new Date(result.expiresAt).getTime()).toBeGreaterThan(Date.now());
    const stored = mocks.invitationUpsert.mock.calls[0][0];
    expect(new URL(result.link).searchParams.get("token")).toBe(stored.create.token);
    expect(stored.update.token).toBe(stored.create.token);
    expect(stored.create.token.length).toBeGreaterThan(40);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.logAction).toHaveBeenCalledWith(org, expect.objectContaining({ changes: expect.objectContaining({ delivery: "link", emailed: false }) }), expect.anything());
  });

  it("refuses a second account invitation for an already linked driver", async () => {
    mocks.linkedDriverMember.mockResolvedValue({ id: "existing-member" });
    const response = await POST(request({ email: "different@example.com", role: "driver", driverId: "driver-marcus", delivery: "link" }));
    expect(response.status).toBe(409);
    expect(mocks.linkedDriverMember).toHaveBeenCalledWith({ where: { orgId: org.orgId, driverId: "driver-marcus" }, select: { id: true } });
    expect(mocks.invitationUpsert).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it("keeps the owner privilege ceiling for link-only invitations", async () => {
    mocks.requireRole.mockResolvedValue({ ...org, role: "admin" });
    const response = await POST(request({ email: "new@example.com", role: "owner", delivery: "link" }));
    expect(response.status).toBe(403);
    expect(mocks.invitationUpsert).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it("requires an explicit driver for a driver invitation", async () => {
    const response = await POST(
      request({ email: "driver@example.com", role: "driver" })
    );

    expect(response.status).toBe(400);
    expect(mocks.driverFindUnique).not.toHaveBeenCalled();
    expect(mocks.invitationUpsert).not.toHaveBeenCalled();
  });

  it("validates and stores the exact same-organization driver link", async () => {
    const response = await POST(
      request({
        email: "driver@example.com",
        role: "driver",
        driverId: "driver-marcus",
      })
    );

    expect(response.status).toBe(200);
    expect(mocks.driverFindUnique).toHaveBeenCalledWith({
      where: {
        orgId_id: { orgId: "org-pilot", id: "driver-marcus" },
      },
      select: { status: true },
    });
    expect(mocks.invitationUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ driverId: "driver-marcus" }),
        update: expect.objectContaining({ driverId: "driver-marcus" }),
      })
    );
    const result = await response.json();
    expect(result).toEqual(
      expect.objectContaining({
        role: "driver",
        driverId: "driver-marcus",
      })
    );
    const [to, , body, options] = mocks.sendEmail.mock.calls[0];
    expect(options.orgId).toBe(org.orgId);
    expect(to).toBe("driver@example.com");
    expect(body).toContain(result.link);
    expect(options.html).toContain(`href="${result.link}"`);
    expect(options.html).toContain("driver@example.com");
    expect(options.html).toContain("Continue with Google");
    expect(mocks.logAction).toHaveBeenCalledWith(
      org,
      expect.objectContaining({
        changes: expect.objectContaining({ driverId: "driver-marcus" }),
      }),
      expect.anything()
    );
  });

  it("refuses a driver id that does not resolve inside the active org", async () => {
    mocks.driverFindUnique.mockResolvedValue(null);

    const response = await POST(
      request({
        email: "driver@example.com",
        role: "driver",
        driverId: "driver-from-another-org",
      })
    );

    expect(response.status).toBe(409);
    expect(mocks.invitationUpsert).not.toHaveBeenCalled();
  });

  it("refuses smuggling a driver link into a non-driver invitation", async () => {
    const response = await POST(
      request({
        email: "dispatcher@example.com",
        role: "dispatcher",
        driverId: "driver-marcus",
      })
    );

    expect(response.status).toBe(400);
    expect(mocks.invitationUpsert).not.toHaveBeenCalled();
  });
});

describe("GET /api/invitations", () => {
  it("reports an expired unaccepted invitation and limits the query to the active company", async () => {
    mocks.invitationFindMany.mockResolvedValue([{ id: "old", email: "driver@example.com", acceptedAt: null, expiresAt: new Date("2020-01-01") }]);
    const response = await GET();
    expect(await response.json()).toEqual([expect.objectContaining({ status: "expired", expiresAt: "2020-01-01T00:00:00.000Z" })]);
    expect(mocks.invitationFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { orgId: org.orgId }, select: expect.objectContaining({ expiresAt: true }) }));
    expect(mocks.invitationFindMany.mock.calls[0][0].select.token).toBeUndefined();
  });

  it("does not list invitations when access is refused", async () => {
    mocks.requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    expect((await GET()).status).toBe(403);
    expect(mocks.invitationFindMany).not.toHaveBeenCalled();
  });
});
