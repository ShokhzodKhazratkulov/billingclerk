import "server-only";

/**
 * Server reads/writes for the compliance lead-days settings (FND-2 in-app
 * half). Mirrors src/lib/trips/settings.ts's readTripSettingsTx/
 * updateTripSettingsTx shape. THE only module that reads/writes an OrgConfig
 * row for a compliance key (spec §4.3 rule 2).
 */
import type { Prisma } from "@prisma/client";
import { withOrg } from "@/lib/with-org";
import {
  COMPLIANCE_SETTING_KEYS,
  encodeComplianceSettingOverrides,
  parseComplianceSettingsRows,
  parseRawOverrides,
  type ComplianceLeadDaysSettings,
  type ComplianceSettingsPatch,
} from "./settings-contract";

const ALL_KEYS = Object.values(COMPLIANCE_SETTING_KEYS);

export async function readComplianceSettingsTx(
  tx: Prisma.TransactionClient,
  orgId: string
): Promise<ComplianceLeadDaysSettings> {
  const rows = await tx.orgConfig.findMany({
    where: { orgId, key: { in: ALL_KEYS } },
    select: { key: true, value: true },
  });
  return parseComplianceSettingsRows(rows);
}

export async function readComplianceSettings(orgId: string): Promise<ComplianceLeadDaysSettings> {
  return withOrg(orgId, (tx) => readComplianceSettingsTx(tx, orgId));
}

/**
 * Merge `patch` into the RAW stored override map (never into the fully
 * resolved one — parseRawOverrides's own doc comment explains why) and
 * upsert the single OrgConfig row. §13 D-7: one JSON row, one upsert, one
 * atomic read of "the current policy" — no per-category row explosion.
 *
 * H4 note: this is a read-modify-write on ONE JSON row, so two admins saving
 * simultaneously can lose one admin's key entirely (not merely the same
 * key) with both getting 200 — LAST-WRITE-WINS on the whole map. This is the
 * identical shape as the shipped src/lib/trips/settings.ts, a house pattern
 * rather than a regression introduced here; the sub-second overlap window
 * is between two admins on one settings screen, PATCH is admin-only
 * (route.ts), and every save writes a critical audit row with before/after
 * (logActionCritical), so a lost update is at least reconstructible.
 */
export async function updateComplianceSettingsTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  patch: ComplianceSettingsPatch
): Promise<{ before: ComplianceLeadDaysSettings; after: ComplianceLeadDaysSettings }> {
  const before = await readComplianceSettingsTx(tx, orgId);
  const existing = await tx.orgConfig.findFirst({
    where: { orgId, key: COMPLIANCE_SETTING_KEYS.leadDaysByCategory },
    select: { value: true },
  });
  // E3/L2-F4: a `null` patch value UNSETS the key (deletes it from the raw
  // override map, falling back to the catalog default) instead of being
  // merged in as a value — the only way an admin can ever remove an
  // override once saved.
  const merged: Record<string, number> = { ...parseRawOverrides(existing?.value ?? null) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete merged[key];
    } else {
      merged[key] = value;
    }
  }
  const encoded = encodeComplianceSettingOverrides(merged);
  await tx.orgConfig.upsert({
    where: { orgId_key: { orgId, key: COMPLIANCE_SETTING_KEYS.leadDaysByCategory } },
    update: { value: encoded, isSecret: false },
    create: { orgId, key: COMPLIANCE_SETTING_KEYS.leadDaysByCategory, value: encoded, isSecret: false },
  });
  return { before, after: await readComplianceSettingsTx(tx, orgId) };
}
