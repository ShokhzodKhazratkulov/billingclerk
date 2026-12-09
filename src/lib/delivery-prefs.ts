/**
 * Per-org delivery preferences (Phase 1a delivery gap), stored as AppConfig
 * key/value rows — the SAME pattern as telegram/settings.ts (the digest toggle)
 * and the invoice sequence: a per-org key, no schema change. Absent row = ON, so
 * existing orgs get invoice/statement auto-email without a backfill.
 *
 * SERVER-ONLY: reads/writes go through withOrg (AppConfig work rides the tx). A
 * client component must never import this — it pulls in db/with-org (defect class
 * C-8); `import "server-only"` fails such a build immediately. The bot /settings
 * handler and the invoice-email path are the callers.
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import { withOrg } from "@/lib/with-org";

const invoiceEmailKey = (orgId: string) => `email_invoice:${orgId}`;
const statementEmailKey = (orgId: string) => `email_statement:${orgId}`;

/** Absent row = ON — only the explicit string "off" disables. Mirrors the digest
 *  toggle so both settings read the same way. */
async function isEnabled(
  orgId: string,
  key: string,
  tx?: Prisma.TransactionClient
): Promise<boolean> {
  const read = async (client: Prisma.TransactionClient) => {
    const row = await client.appConfig.findUnique({ where: { key }, select: { value: true } });
    return row?.value !== "off";
  };
  return tx ? read(tx) : withOrg(orgId, read);
}

async function setEnabled(
  orgId: string,
  key: string,
  enabled: boolean,
  tx?: Prisma.TransactionClient
): Promise<void> {
  const value = enabled ? "on" : "off";
  const write = async (client: Prisma.TransactionClient) => {
    await client.appConfig.upsert({
      where: { key },
      create: { id: crypto.randomUUID(), key, value, isSecret: false, updatedAt: new Date() },
      update: { value, updatedAt: new Date() },
    });
  };
  if (tx) return write(tx);
  await withOrg(orgId, write);
}

/** Is invoice auto-email on for this org? (absent = ON) */
export function invoiceEmailEnabled(
  orgId: string,
  tx?: Prisma.TransactionClient
): Promise<boolean> {
  return isEnabled(orgId, invoiceEmailKey(orgId), tx);
}

export function setInvoiceEmail(
  orgId: string,
  on: boolean,
  tx?: Prisma.TransactionClient
): Promise<void> {
  return setEnabled(orgId, invoiceEmailKey(orgId), on, tx);
}

/** Statement auto-email toggle (wired here now for PR 1a-4; cheap to add). */
export function statementEmailEnabled(
  orgId: string,
  tx?: Prisma.TransactionClient
): Promise<boolean> {
  return isEnabled(orgId, statementEmailKey(orgId), tx);
}

export function setStatementEmail(
  orgId: string,
  on: boolean,
  tx?: Prisma.TransactionClient
): Promise<void> {
  return setEnabled(orgId, statementEmailKey(orgId), on, tx);
}

// REMOVED 2026-08-04 (§23 Decision 3, lever 2 — signed "delete outright"): the
// `dunning_emails:<orgId>` toggle and its `isEnabledOptIn` (absent row = OFF)
// reader. It gated a second, weaker broker-email path in the billing cron — no
// ladder, no cap, no cooldown, no untrusted-email trust check — entirely outside
// the AR agent, flippable from web Settings or the Telegram bot. Deleting it is
// what makes "every participating org is draft-only" true from `ar_agent_config`
// alone. Broker dunning now has exactly ONE path: the AR agent. Do not re-add a
// per-org opt-in here; autonomy above draft-only is a separate signed project.
