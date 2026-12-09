/** Client-safe Trip Operations rollout settings and strict storage parsing. */
import { z } from "zod";
import type { Role } from "@/lib/role-types";

export const TRIP_SETTING_KEYS = {
  tripsEnabled: "trips.enabled",
  fleetAssetsEnabled: "fleetAssets.enabled",
  defaultOperationsView: "trips.defaultOperationsView",
  capacityOverrideRoles: "trips.capacityOverrideRoles",
  requirePtiForRelease: "trips.requirePtiForRelease",
  driverPayEnabled: "trips.driverPayEnabled",
} as const;

export type TripSettingField = keyof typeof TRIP_SETTING_KEYS;
export type TripSettingKey = (typeof TRIP_SETTING_KEYS)[TripSettingField];
export type TripOperationsView = "dispatch" | "trips";

/** Flips only when Phase 11 compensation plus both-grain settlement ships. */
export const TRIP_DRIVER_PAY_AVAILABLE = true;

export const TRIP_CAPACITY_OVERRIDE_ROLES = ["owner", "admin", "dispatcher"] as const;
export type TripCapacityOverrideRole = (typeof TRIP_CAPACITY_OVERRIDE_ROLES)[number];

export interface TripSettings {
  tripsEnabled: boolean;
  fleetAssetsEnabled: boolean;
  defaultOperationsView: TripOperationsView;
  capacityOverrideRoles: TripCapacityOverrideRole[];
  requirePtiForRelease: boolean;
  driverPayEnabled: boolean;
  /** Stored values that failed strict parsing. The effective value is fail-closed. */
  invalidKeys: TripSettingKey[];
}

export const TRIP_SETTINGS_DEFAULTS: Omit<TripSettings, "invalidKeys"> = {
  tripsEnabled: false,
  fleetAssetsEnabled: false,
  defaultOperationsView: "dispatch",
  capacityOverrideRoles: [],
  requirePtiForRelease: false,
  driverPayEnabled: false,
};

const capacityRoleSchema = z.enum(TRIP_CAPACITY_OVERRIDE_ROLES);
const settingsPatchShape = {
  tripsEnabled: z.boolean().optional(),
  fleetAssetsEnabled: z.boolean().optional(),
  defaultOperationsView: z.enum(["dispatch", "trips"]).optional(),
  capacityOverrideRoles: z.array(capacityRoleSchema).max(TRIP_CAPACITY_OVERRIDE_ROLES.length).optional(),
  requirePtiForRelease: z.boolean().optional(),
  driverPayEnabled: z.boolean().optional(),
};

export const tripSettingsPatchSchema = z
  .object(settingsPatchShape)
  .strict()
  .refine((value) => Object.keys(value).length > 0, "At least one Trip setting is required")
  .refine(
    (value) => value.driverPayEnabled !== true || TRIP_DRIVER_PAY_AVAILABLE,
    "Trip-based driver pay is unavailable until compensation and settlement controls are installed"
  );
export type TripSettingsPatch = z.infer<typeof tripSettingsPatchSchema>;

function parseBoolean(
  key: TripSettingKey,
  raw: string | undefined,
  absent: boolean,
  corrupt: boolean,
  invalidKeys: TripSettingKey[]
): boolean {
  if (raw === undefined) return absent;
  if (raw === "true") return true;
  if (raw === "false") return false;
  invalidKeys.push(key);
  return corrupt;
}

/**
 * Parse independent OrgConfig rows. Missing values retain the documented
 * rollout defaults; corrupt values choose the restrictive result and are
 * surfaced to operators instead of being silently normalized.
 */
export function parseTripSettingsRows(
  rows: readonly { key: string; value: string }[]
): TripSettings {
  const values = new Map(rows.map((row) => [row.key, row.value]));
  const invalidKeys: TripSettingKey[] = [];
  const viewRaw = values.get(TRIP_SETTING_KEYS.defaultOperationsView);
  let defaultOperationsView: TripOperationsView = "dispatch";
  if (viewRaw === "dispatch" || viewRaw === "trips") defaultOperationsView = viewRaw;
  else if (viewRaw !== undefined) invalidKeys.push(TRIP_SETTING_KEYS.defaultOperationsView);

  const rolesRaw = values.get(TRIP_SETTING_KEYS.capacityOverrideRoles);
  let capacityOverrideRoles: TripCapacityOverrideRole[] = [];
  if (rolesRaw !== undefined) {
    try {
      const parsed = z.array(capacityRoleSchema).safeParse(JSON.parse(rolesRaw));
      if (parsed.success && new Set(parsed.data).size === parsed.data.length) {
        capacityOverrideRoles = parsed.data;
      } else {
        invalidKeys.push(TRIP_SETTING_KEYS.capacityOverrideRoles);
      }
    } catch {
      invalidKeys.push(TRIP_SETTING_KEYS.capacityOverrideRoles);
    }
  }

  return {
    tripsEnabled: parseBoolean(
      TRIP_SETTING_KEYS.tripsEnabled,
      values.get(TRIP_SETTING_KEYS.tripsEnabled),
      false,
      false,
      invalidKeys
    ),
    fleetAssetsEnabled: parseBoolean(
      TRIP_SETTING_KEYS.fleetAssetsEnabled,
      values.get(TRIP_SETTING_KEYS.fleetAssetsEnabled),
      false,
      false,
      invalidKeys
    ),
    defaultOperationsView,
    capacityOverrideRoles,
    requirePtiForRelease: parseBoolean(
      TRIP_SETTING_KEYS.requirePtiForRelease,
      values.get(TRIP_SETTING_KEYS.requirePtiForRelease),
      false,
      true,
      invalidKeys
    ),
    driverPayEnabled: parseBoolean(
      TRIP_SETTING_KEYS.driverPayEnabled,
      values.get(TRIP_SETTING_KEYS.driverPayEnabled),
      false,
      false,
      invalidKeys
    ) && TRIP_DRIVER_PAY_AVAILABLE,
    invalidKeys: [...new Set(invalidKeys)],
  };
}

export function encodeTripSetting(field: TripSettingField, value: TripSettingsPatch[TripSettingField]): string {
  if (field === "capacityOverrideRoles") return JSON.stringify(value);
  return String(value);
}

export function canOverrideTripCapacity(settings: TripSettings, role: string): role is Role {
  return settings.capacityOverrideRoles.some((allowed) => allowed === role);
}

export function defaultOperationsHref(settings: TripSettings | undefined): "/dispatch" | "/trips" {
  return settings?.tripsEnabled && settings.defaultOperationsView === "trips"
    ? "/trips"
    : "/dispatch";
}
