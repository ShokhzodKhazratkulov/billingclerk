/**
 * Per-org bot preferences, stored as AppConfig key/value rows (same table the
 * invoice sequence uses — key scoped by orgId, no schema change). One setting
 * today: whether the daily Telegram digest push is on. Absent row = ON, so
 * existing orgs keep their digest without a backfill.
 */
import { withOrg } from "@/lib/with-org";
import type { Prisma } from "@prisma/client";

const digestKey = (orgId: string) => `tg_digest:${orgId}`;

export async function isDigestEnabled(
  orgId: string,
  tx?: Prisma.TransactionClient
): Promise<boolean> {
  const read = async (client: Prisma.TransactionClient) => {
    const row = await client.appConfig.findUnique({ where: { key: digestKey(orgId) }, select: { value: true } });
    return row?.value !== "off";
  };
  return tx ? read(tx) : withOrg(orgId, read);
}

export async function setDigestEnabled(
  orgId: string,
  enabled: boolean,
  tx?: Prisma.TransactionClient
): Promise<void> {
  const value = enabled ? "on" : "off";
  const write = async (client: Prisma.TransactionClient) => {
    await client.appConfig.upsert({
      where: { key: digestKey(orgId) },
      create: { id: crypto.randomUUID(), key: digestKey(orgId), value, isSecret: false, updatedAt: new Date() },
      update: { value, updatedAt: new Date() },
    });
  };
  if (tx) return write(tx);
  await withOrg(orgId, write);
}
