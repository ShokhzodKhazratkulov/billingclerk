import "server-only";

import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { withOrg } from "@/lib/with-org";
import {
  PTI_SETTING_KEYS,
  parsePtiSettingsRows,
  type PtiSettings,
  type PtiSettingsPatch,
} from "@/lib/pti-settings-contract";

/** Submitters and policy changes share this lock before reading the policy. */
export function takePtiSettingsLock(tx: Prisma.TransactionClient, orgId: string): Promise<void> {
  return takeAdvisoryXactLock(tx, `pti-settings:${orgId}`);
}

/** The caller owns the tenant transaction; submission reads its policy here. */
export async function getPtiSettings(
  tx: Prisma.TransactionClient,
  orgId: string,
): Promise<PtiSettings> {
  const rows = await tx.orgConfig.findMany({
    where: { orgId, key: { in: Object.values(PTI_SETTING_KEYS) } },
    select: { key: true, value: true },
  });
  return parsePtiSettingsRows(rows);
}

export function readPtiSettings(orgId: string): Promise<PtiSettings> {
  return withOrg(orgId, (tx) => getPtiSettings(tx, orgId));
}

export async function updatePtiSettings(
  tx: Prisma.TransactionClient,
  orgId: string,
  patch: PtiSettingsPatch,
): Promise<{ before: PtiSettings; after: PtiSettings }> {
  await takePtiSettingsLock(tx, orgId);
  const before = await getPtiSettings(tx, orgId);
  const updates: { key: string; value: string }[] = [];
  if (patch.requireDefectPhoto !== undefined) updates.push({ key: PTI_SETTING_KEYS.requireDefectPhoto, value: String(patch.requireDefectPhoto) });
  if (patch.policy) updates.push({ key: PTI_SETTING_KEYS.policy, value: JSON.stringify({ ...patch.policy, version: before.policy.version + 1 }) });
  for (const { key, value } of updates) await tx.orgConfig.upsert({
    where: { orgId_key: { orgId, key } },
    create: { orgId, key, value, isSecret: false },
    update: { value, isSecret: false },
  });
  return { before, after: await getPtiSettings(tx, orgId) };
}
