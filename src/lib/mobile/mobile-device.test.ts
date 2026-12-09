import { beforeEach, describe, expect, it, vi } from "vitest";

const takeAdvisoryXactLock = vi.fn();
const logAction = vi.fn();

vi.mock("@/lib/advisory-lock", () => ({
  takeAdvisoryXactLock: (...args: unknown[]) => takeAdvisoryXactLock(...args),
}));
vi.mock("@/lib/audit", () => ({
  logAction: (...args: unknown[]) => logAction(...args),
}));

import {
  MobileDeviceRegistrationConflict,
  registerMobileDevice,
  revokeMobileDevice,
} from "./mobile-device";

const actor = {
  userId: "user-1",
  email: "driver@example.com",
  orgId: "org-1",
  role: "driver" as const,
  driverId: "driver-1",
};
const now = new Date("2026-08-12T12:00:00.000Z");

function txFixture() {
  return {
    $executeRaw: vi.fn().mockResolvedValue(1),
    mobileDevice: {
      upsert: vi.fn().mockResolvedValue({
        id: "device-1",
        installationId: "install-123",
        status: "Active",
        lastSeenAt: now,
      }),
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "device-1" }),
      updateMany: vi.fn(),
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  takeAdvisoryXactLock.mockResolvedValue(undefined);
  logAction.mockResolvedValue(undefined);
});

describe("mobile device ownership", () => {
  it("locks the installation then transfers an exact token before upsert", async () => {
    const tx = txFixture();

    await registerMobileDevice(
      actor,
      {
        installationId: "install-123",
        expoPushToken: "ExpoPushToken[token-1]",
        appVersion: "1.0.0",
        platform: "ios",
      },
      {},
      tx as never,
      now
    );

    expect(takeAdvisoryXactLock).toHaveBeenCalledWith(
      tx,
      "mobile-device-installation:org-1:user-1:install-123"
    );
    expect(tx.$executeRaw).toHaveBeenCalledOnce();
    expect(takeAdvisoryXactLock.mock.invocationCallOrder[0]).toBeLessThan(
      tx.mobileDevice.findFirst.mock.invocationCallOrder[0]
    );
    expect(tx.mobileDevice.findFirst.mock.invocationCallOrder[0]).toBeLessThan(
      tx.$executeRaw.mock.invocationCallOrder[0]
    );
    const rawCall = tx.$executeRaw.mock.calls[0];
    expect(rawCall[0].join("?")).toContain(
      "public.transfer_mobile_expo_push_token"
    );
    expect(rawCall.slice(1)).toEqual([
      "org-1",
      "ExpoPushToken[token-1]",
      now,
    ]);
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.mobileDevice.upsert.mock.invocationCallOrder[0]
    );
  });

  it("preserves a null-token registration without invoking the privileged transfer", async () => {
    const tx = txFixture();

    await registerMobileDevice(
      actor,
      {
        installationId: "install-123",
        expoPushToken: null,
        appVersion: "1.0.0",
        platform: "ios",
      },
      {},
      tx as never,
      now
    );

    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.mobileDevice.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ expoPushToken: null }),
        update: expect.objectContaining({ expoPushToken: null }),
      })
    );
  });

  it("revokes only the authenticated user's installation", async () => {
    const tx = txFixture();
    tx.mobileDevice.findFirst.mockResolvedValue({
      id: "device-1",
      status: "Active",
      expoPushToken: "ExpoPushToken[token-1]",
      registrationSequence: 0,
    });
    tx.mobileDevice.updateMany.mockResolvedValue({ count: 1 });

    await expect(
      revokeMobileDevice(
        actor,
        { installationId: "install-123" },
        {},
        tx as never,
        now
      )
    ).resolves.toEqual({ revoked: true });

    const scope = {
      id: "device-1",
      orgId: "org-1",
      userId: "user-1",
      installationId: "install-123",
    };
    expect(tx.mobileDevice.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          orgId: "org-1",
          userId: "user-1",
          installationId: "install-123",
        },
      })
    );
    expect(tx.mobileDevice.updateMany).toHaveBeenCalledWith({
      where: scope,
      data: {
        expoPushToken: null,
        status: "Disabled",
        registrationSequence: 0,
        lastSeenAt: now,
      },
    });
  });

  it("reports an idempotent miss without fabricating a revocation audit", async () => {
    const tx = txFixture();
    tx.mobileDevice.findFirst.mockResolvedValue(null);

    await expect(
      revokeMobileDevice(
        actor,
        { installationId: "install-123" },
        {},
        tx as never,
        now
      )
    ).resolves.toEqual({ revoked: false });
    expect(tx.mobileDevice.updateMany).not.toHaveBeenCalled();
    expect(logAction).not.toHaveBeenCalled();
  });
});

describe("mobile registration ordering fence", () => {
  const registration = {
    installationId: "install-123",
    expoPushToken: "ExpoPushToken[token-1]",
    appVersion: "1.0.0",
    platform: "android" as const,
  };

  function orderedFixture() {
    const tx = txFixture();
    type Row = {
      id: string;
      status: string;
      expoPushToken: string | null;
      registrationSequence: number;
      platform?: string;
    };
    let row: Row | null = null;
    tx.mobileDevice.findFirst.mockImplementation(async () => row && { ...row });
    tx.mobileDevice.upsert.mockImplementation(async ({ create, update }) => {
      row = row ? { ...row, ...update } : { id: "device-1", ...create };
      return row;
    });
    tx.mobileDevice.create.mockImplementation(async ({ data }) => {
      row = { id: "device-1", ...data };
      return row;
    });
    tx.mobileDevice.updateMany.mockImplementation(async ({ data }) => {
      if (!row) return { count: 0 };
      row = { ...row, ...data };
      return { count: 1 };
    });
    return { tx, row: () => row };
  }

  it("allows legacy iOS registration until the first ordered write, then refuses legacy PUT and DELETE", async () => {
    const { tx, row } = orderedFixture();
    const legacy = { ...registration, platform: "ios" as const };
    await registerMobileDevice(actor, legacy, {}, tx as never, now);
    expect(row()?.registrationSequence).toBe(0);
    await registerMobileDevice(actor, { ...legacy, registrationSequence: 1 }, {}, tx as never, now);
    expect(row()?.registrationSequence).toBe(1);
    tx.$executeRaw.mockClear();
    await expect(registerMobileDevice(actor, legacy, {}, tx as never, now))
      .rejects.toBeInstanceOf(MobileDeviceRegistrationConflict);
    await expect(revokeMobileDevice(actor, { installationId: legacy.installationId }, {}, tx as never, now))
      .rejects.toBeInstanceOf(MobileDeviceRegistrationConflict);
    expect(row()).toMatchObject({ registrationSequence: 1, status: "Active" });
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it("retains a newer null permission write when an older token registration arrives later", async () => {
    const { tx, row } = orderedFixture();
    await registerMobileDevice(actor, {
      ...registration, expoPushToken: null, registrationSequence: 2,
    }, {}, tx as never, now);
    await expect(registerMobileDevice(actor, {
      ...registration, registrationSequence: 1,
    }, {}, tx as never, now)).rejects.toMatchObject({ code: "MOBILE_DEVICE_REGISTRATION_STALE" });
    expect(row()).toMatchObject({ expoPushToken: null, registrationSequence: 2 });
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(logAction).toHaveBeenCalledOnce();
  });

  it("keeps a disabled tombstone when DELETE precedes the first token PUT", async () => {
    const { tx, row } = orderedFixture();
    await expect(revokeMobileDevice(actor, {
      installationId: registration.installationId, platform: "android", registrationSequence: 2,
    }, {}, tx as never, now)).resolves.toEqual({ revoked: true });
    expect(row()).toMatchObject({
      platform: "android", status: "Disabled", expoPushToken: null, registrationSequence: 2,
    });
    await expect(registerMobileDevice(actor, {
      ...registration, registrationSequence: 1,
    }, {}, tx as never, now)).rejects.toBeInstanceOf(MobileDeviceRegistrationConflict);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    await registerMobileDevice(actor, { ...registration, registrationSequence: 3 }, {}, tx as never, now);
    expect(row()).toMatchObject({ status: "Active", registrationSequence: 3 });
  });

  it("advances an existing row on revoke and rejects duplicate or lower sequences without side effects", async () => {
    const { tx, row } = orderedFixture();
    await registerMobileDevice(actor, { ...registration, registrationSequence: 10 }, {}, tx as never, now);
    await revokeMobileDevice(actor, {
      installationId: registration.installationId, platform: "android", registrationSequence: 11,
    }, {}, tx as never, now);
    expect(row()).toMatchObject({ status: "Disabled", expoPushToken: null, registrationSequence: 11 });
    vi.clearAllMocks();
    for (const sequence of [10, 11]) {
      await expect(registerMobileDevice(actor, {
        ...registration, registrationSequence: sequence,
      }, {}, tx as never, now)).rejects.toBeInstanceOf(MobileDeviceRegistrationConflict);
      await expect(revokeMobileDevice(actor, {
        installationId: registration.installationId, platform: "android", registrationSequence: sequence,
      }, {}, tx as never, now)).rejects.toBeInstanceOf(MobileDeviceRegistrationConflict);
    }
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.mobileDevice.upsert).not.toHaveBeenCalled();
    expect(tx.mobileDevice.updateMany).not.toHaveBeenCalled();
    expect(tx.mobileDevice.create).not.toHaveBeenCalled();
    expect(logAction).not.toHaveBeenCalled();
  });
});
