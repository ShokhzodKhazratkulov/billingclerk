/**
 * Per-org pipeline controls stored in the global AppConfig table. Every key is
 * derived here from the authenticated org id; callers never supply a raw
 * AppConfig key. Absent rows default ON so this control does not silently stop
 * automations that were already live before the settings surface existed.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import { withOrg } from "@/lib/with-org";
import {
  AUTOMATION_KEYS,
  type AutomationKey,
  type AutomationPrefs,
} from "@/lib/automation-prefs-shared";

export { AUTOMATION_KEYS } from "@/lib/automation-prefs-shared";
export type { AutomationKey, AutomationPrefs } from "@/lib/automation-prefs-shared";

const CONFIG_NAMES: Record<AutomationKey, string> = {
  reconAgent: "automation_recon_agent",
  verifyAgent: "automation_verify_agent",
};

function configKey(orgId: string, key: AutomationKey): string {
  return `${CONFIG_NAMES[key]}:${orgId}`;
}

function enabled(value: string | undefined): boolean {
  return value !== "off";
}

export async function automationEnabled(orgId: string, key: AutomationKey): Promise<boolean> {
  return withOrg(orgId, async (tx) => {
    const row = await tx.appConfig.findUnique({
      where: { key: configKey(orgId, key) },
      select: { value: true },
    });
    return enabled(row?.value);
  });
}

/**
 * Persist one flag. Supplying an existing org transaction lets a route keep
 * this write and its awaited audit event atomic; ordinary callers get a fresh
 * withOrg transaction.
 */
export async function setAutomation(
  orgId: string,
  key: AutomationKey,
  on: boolean,
  tx?: Prisma.TransactionClient
): Promise<void> {
  const write = async (client: Prisma.TransactionClient) => {
    const value = on ? "on" : "off";
    await client.appConfig.upsert({
      where: { key: configKey(orgId, key) },
      create: {
        id: crypto.randomUUID(),
        key: configKey(orgId, key),
        value,
        isSecret: false,
        updatedAt: new Date(),
      },
      update: { value, updatedAt: new Date() },
    });
  };
  if (tx) return write(tx);
  await withOrg(orgId, write);
}

/** Read all four flags with one query inside one org transaction. */
export async function getAutomationPrefs(
  orgId: string,
  tx?: Prisma.TransactionClient
): Promise<AutomationPrefs> {
  const read = async (client: Prisma.TransactionClient) => {
    const keys = AUTOMATION_KEYS.map((key) => configKey(orgId, key));
    const rows = await client.appConfig.findMany({
      where: { key: { in: keys } },
      select: { key: true, value: true },
    });
    const values = new Map(rows.map((row) => [row.key, row.value]));
    return {
      reconAgent: enabled(values.get(configKey(orgId, "reconAgent"))),
      verifyAgent: enabled(values.get(configKey(orgId, "verifyAgent"))),
    };
  };
  if (tx) return read(tx);
  return withOrg(orgId, read);
}
