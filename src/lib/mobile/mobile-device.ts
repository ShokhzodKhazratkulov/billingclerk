import "server-only";

import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { logAction } from "@/lib/audit";
import type { MobileContext } from "@/lib/mobile/context";
import type {
  MobileDeviceInput,
  MobileDeviceRevokeInput,
} from "@/lib/mobile/operations-contract";

type Db = Prisma.TransactionClient;

export class MobileDeviceRegistrationConflict extends Error {
  readonly code = "MOBILE_DEVICE_REGISTRATION_STALE";

  constructor() {
    super("This device registration was superseded by a newer request.");
    this.name = "MobileDeviceRegistrationConflict";
  }
}

function assertRegistrationSequence(current: number, incoming: number | undefined): void {
  // Old binaries can register/revoke only rows that have never adopted ordering.
  // In particular, an omitted sequence cannot reset a fenced row back to zero.
  if (incoming === undefined ? current > 0 : incoming <= current) {
    throw new MobileDeviceRegistrationConflict();
  }
}

function installationLockKey(
  actor: MobileContext,
  installationId: string
): string {
  return `mobile-device-installation:${actor.orgId}:${actor.userId}:${installationId}`;
}

async function transferExpoPushToken(
  actor: MobileContext,
  expoPushToken: string,
  tx: Db,
  now: Date
): Promise<void> {
  // This exact-match SECURITY DEFINER function is the only runtime capability
  // that crosses MobileDevice RLS. It verifies app.current_org, takes a global
  // token lock, and clears only rows holding this exact token.
  await tx.$executeRaw`
    SELECT public.transfer_mobile_expo_push_token(
      ${actor.orgId}::TEXT,
      ${expoPushToken}::TEXT,
      ${now}::TIMESTAMP
    )
  `;
}

export async function registerMobileDevice(
  actor: MobileContext,
  input: MobileDeviceInput,
  metadata: { ip?: string; userAgent?: string },
  tx: Db,
  now: Date = new Date()
) {
  await takeAdvisoryXactLock(tx, installationLockKey(actor, input.installationId));
  const current = await tx.mobileDevice.findFirst({
    where: {
      orgId: actor.orgId,
      userId: actor.userId,
      installationId: input.installationId,
    },
    select: { registrationSequence: true },
  });
  // Check before the privileged token transfer: a stale registration must not
  // clear the token from any other installation or tenant.
  assertRegistrationSequence(current?.registrationSequence ?? 0, input.registrationSequence);

  if (input.expoPushToken) {
    await transferExpoPushToken(actor, input.expoPushToken, tx, now);
  }

  const device = await tx.mobileDevice.upsert({
    where: {
      orgId_userId_installationId: {
        orgId: actor.orgId,
        userId: actor.userId,
        installationId: input.installationId,
      },
    },
    create: {
      orgId: actor.orgId,
      userId: actor.userId,
      driverId: actor.driverId,
      installationId: input.installationId,
      expoPushToken: input.expoPushToken,
      registrationSequence: input.registrationSequence ?? 0,
      platform: input.platform,
      status: "Active",
      appVersion: input.appVersion,
      lastSeenAt: now,
    },
    update: {
      driverId: actor.driverId,
      expoPushToken: input.expoPushToken,
      registrationSequence: input.registrationSequence ?? 0,
      platform: input.platform,
      status: "Active",
      appVersion: input.appVersion,
      lastSeenAt: now,
    },
    select: {
      id: true,
      installationId: true,
      status: true,
      lastSeenAt: true,
    },
  });

  await logAction(
    actor,
    {
      action: "mobile.device.register",
      entityType: "MobileDevice",
      entityId: device.id,
      changes: {
        after: {
          installationId: device.installationId,
          notificationsEnabled: input.expoPushToken !== null,
          platform: input.platform,
          appVersion: input.appVersion,
        },
      },
      route: "PUT /api/mobile/v1/devices",
      ip: metadata.ip,
      userAgent: metadata.userAgent,
    },
    tx
  );

  return device;
}

export async function revokeMobileDevice(
  actor: MobileContext,
  input: MobileDeviceRevokeInput,
  metadata: { ip?: string; userAgent?: string },
  tx: Db,
  now: Date = new Date()
): Promise<{ revoked: boolean }> {
  await takeAdvisoryXactLock(tx, installationLockKey(actor, input.installationId));
  const device = await tx.mobileDevice.findFirst({
    where: {
      orgId: actor.orgId,
      userId: actor.userId,
      installationId: input.installationId,
    },
    select: { id: true, status: true, expoPushToken: true, registrationSequence: true },
  });
  assertRegistrationSequence(device?.registrationSequence ?? 0, input.registrationSequence);
  if (!device && input.registrationSequence === undefined) return { revoked: false };

  let deviceId: string;
  if (device) {
    deviceId = device.id;
    const updated = await tx.mobileDevice.updateMany({
      where: {
        id: device.id,
        orgId: actor.orgId,
        userId: actor.userId,
        installationId: input.installationId,
      },
      data: {
        expoPushToken: null,
        status: "Disabled",
        registrationSequence: input.registrationSequence ?? 0,
        lastSeenAt: now,
      },
    });
    if (updated.count !== 1) {
      throw new Error("Mobile device revocation lost its installation claim.");
    }
  } else {
    if (!input.platform) throw new Error("Sequenced device revocation requires a platform.");
    // The first token PUT may still be in flight. Keep a tombstone so it cannot
    // register after a completed DELETE, even when no row existed at DELETE time.
    const tombstone = await tx.mobileDevice.create({
      data: {
        orgId: actor.orgId,
        userId: actor.userId,
        driverId: actor.driverId,
        installationId: input.installationId,
        expoPushToken: null,
        platform: input.platform,
        status: "Disabled",
        registrationSequence: input.registrationSequence,
        lastSeenAt: now,
      },
      select: { id: true },
    });
    deviceId = tombstone.id;
  }

  await logAction(
    actor,
    {
      action: "mobile.device.revoke",
      entityType: "MobileDevice",
      entityId: deviceId,
      changes: {
        before: {
          installationId: input.installationId,
          notificationsEnabled: device ? device.expoPushToken !== null : false,
          status: device?.status ?? null,
        },
        after: {
          installationId: input.installationId,
          notificationsEnabled: false,
          status: "Disabled",
        },
      },
      route: "DELETE /api/mobile/v1/devices",
      ip: metadata.ip,
      userAgent: metadata.userAgent,
    },
    tx
  );

  return { revoked: true };
}
