import "server-only";

import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { withOrg } from "@/lib/with-org";
import {
  TRIP_SETTING_KEYS,
  encodeTripSetting,
  parseTripSettingsRows,
  type TripSettingField,
  type TripSettings,
  type TripSettingsPatch,
} from "./settings-contract";

const ALL_KEYS = Object.values(TRIP_SETTING_KEYS);

export class TripOperationsDisabledError extends Error {
  constructor() {
    super("Trip Operations is disabled for this organization");
    this.name = "TripOperationsDisabledError";
  }
}

export class FleetAssetsDisabledError extends Error {
  constructor() {
    super("Fleet asset changes are disabled for this organization");
    this.name = "FleetAssetsDisabledError";
  }
}

export class TripDriverPayDisabledError extends Error {
  constructor() {
    super("Trip-based driver pay is disabled for this organization");
    this.name = "TripDriverPayDisabledError";
  }
}

export function requireTripDriverPayEnabled(settings: TripSettings): void {
  if (!settings.driverPayEnabled) throw new TripDriverPayDisabledError();
}

/**
 * The first lock in every Trip write and every settings flip. When disabling
 * returns, no earlier Trip write remains in flight; every later writer reads
 * the disabled value under the same lock and refuses.
 */
export async function takeTripFeatureLock(
  tx: Prisma.TransactionClient,
  orgId: string
): Promise<void> {
  await takeAdvisoryXactLock(tx, `trip-feature:${orgId}`);
}

export async function readTripSettingsTx(
  tx: Prisma.TransactionClient,
  orgId: string
): Promise<TripSettings> {
  const rows = await tx.orgConfig.findMany({
    where: { orgId, key: { in: ALL_KEYS } },
    select: { key: true, value: true },
  });
  return parseTripSettingsRows(rows);
}

export async function readTripSettings(orgId: string): Promise<TripSettings> {
  return withOrg(orgId, (tx) => readTripSettingsTx(tx, orgId));
}

export async function requireTripWritesEnabledTx(
  tx: Prisma.TransactionClient,
  orgId: string
): Promise<TripSettings> {
  await takeTripFeatureLock(tx, orgId);
  const settings = await readTripSettingsTx(tx, orgId);
  if (!settings.tripsEnabled) throw new TripOperationsDisabledError();
  return settings;
}

export async function requireFleetAssetWritesEnabledTx(
  tx: Prisma.TransactionClient,
  orgId: string
): Promise<TripSettings> {
  await takeTripFeatureLock(tx, orgId);
  const settings = await readTripSettingsTx(tx, orgId);
  if (!settings.fleetAssetsEnabled) throw new FleetAssetsDisabledError();
  return settings;
}

export async function updateTripSettingsTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  patch: TripSettingsPatch
): Promise<{ before: TripSettings; after: TripSettings }> {
  await takeTripFeatureLock(tx, orgId);
  const before = await readTripSettingsTx(tx, orgId);
  for (const [field, value] of Object.entries(patch) as Array<
    [TripSettingField, TripSettingsPatch[TripSettingField]]
  >) {
    if (value === undefined) continue;
    const key = TRIP_SETTING_KEYS[field];
    const encoded = encodeTripSetting(field, value);
    await tx.orgConfig.upsert({
      where: { orgId_key: { orgId, key } },
      update: { value: encoded, isSecret: false },
      create: { orgId, key, value: encoded, isSecret: false },
    });
  }
  return { before, after: await readTripSettingsTx(tx, orgId) };
}
