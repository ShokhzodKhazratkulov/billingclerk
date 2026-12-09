import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  memberFindFirst: vi.fn(),
  memberCount: vi.fn(),
  memberUpdate: vi.fn(),
  driverFindUnique: vi.fn(),
  logAction: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  default: {
    userOrganization: { findFirst: mocks.memberFindFirst },
  },
}));

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/audit", () => ({ logAction: mocks.logAction }));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn((_orgId: string, work: (tx: unknown) => unknown) =>
    work({
      userOrganization: {
        count: mocks.memberCount,
        update: mocks.memberUpdate,
      },
      driver: { findUnique: mocks.driverFindUnique },
    })
  ),
}));

import { PUT } from "./route";

const org = {
  orgId: "org-pilot",
  role: "owner",
  email: "owner@example.com",
  userId: "owner-user",
};
const member = {
  id: "membership-1",
  userId: "driver-user",
  orgId: "org-pilot",
  role: "dispatcher",
  status: "active",
  driverId: null,
};

function request(body: unknown) {
  return new NextRequest("http://local.test/api/members", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(org);
  mocks.memberFindFirst.mockResolvedValue(member);
  mocks.memberCount.mockResolvedValue(2);
  mocks.driverFindUnique.mockResolvedValue({ status: "Active" });
  mocks.memberUpdate.mockImplementation(({ data }: { data: object }) =>
    Promise.resolve({ ...member, ...data })
  );
  mocks.logAction.mockResolvedValue(undefined);
});

describe("PUT /api/members driver identity", () => {
  it("requires an explicit Driver record for active driver access", async () => {
    const response = await PUT(
      request({ id: member.id, role: "driver" })
    );

    expect(response.status).toBe(409);
    expect(mocks.memberUpdate).not.toHaveBeenCalled();
  });

  it("validates the composite tenant key and stores the selected driver", async () => {
    const response = await PUT(
      request({
        id: member.id,
        role: "driver",
        driverId: "driver-marcus",
      })
    );

    expect(response.status).toBe(200);
    expect(mocks.memberFindFirst).toHaveBeenCalledWith({
      where: { id: member.id, orgId: "org-pilot" },
    });
    expect(mocks.driverFindUnique).toHaveBeenCalledWith({
      where: {
        orgId_id: { orgId: "org-pilot", id: "driver-marcus" },
      },
      select: { status: true },
    });
    expect(mocks.memberUpdate).toHaveBeenCalledWith({
      where: { id: member.id },
      data: { role: "driver", driverId: "driver-marcus" },
    });
    expect(await response.json()).toEqual({
      id: member.id,
      role: "driver",
      status: "active",
      driverId: "driver-marcus",
    });
  });

  it("refuses cross-org, missing, or inactive driver records", async () => {
    mocks.driverFindUnique.mockResolvedValue(null);

    const response = await PUT(
      request({
        id: member.id,
        role: "driver",
        driverId: "driver-from-another-org",
      })
    );

    expect(response.status).toBe(409);
    expect(mocks.memberUpdate).not.toHaveBeenCalled();
  });

  it("clears the driver link when access changes to a non-driver role", async () => {
    mocks.memberFindFirst.mockResolvedValue({
      ...member,
      role: "driver",
      driverId: "driver-marcus",
    });

    const response = await PUT(
      request({ id: member.id, role: "dispatcher" })
    );

    expect(response.status).toBe(200);
    expect(mocks.driverFindUnique).not.toHaveBeenCalled();
    expect(mocks.memberUpdate).toHaveBeenCalledWith({
      where: { id: member.id },
      data: { role: "dispatcher", driverId: null },
    });
  });
});
