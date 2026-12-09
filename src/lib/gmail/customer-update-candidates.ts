import "server-only";
import prisma from "@/lib/db";

const CURSOR_KEY = "cron:gmail-customer-updates:org-cursor";
const ORG_ID_PATTERN = /^[A-Za-z0-9_-]{1,200}$/;
export const MAX_GMAIL_CUSTOMER_UPDATE_ORGS_PER_RUN = 100;

async function readCursor(): Promise<string | null> {
  const row = await prisma.appConfig.findUnique({
    where: { key: CURSOR_KEY },
    select: { value: true },
  });
  return row && ORG_ID_PATTERN.test(row.value) ? row.value : null;
}

export async function collectGmailCustomerUpdateOrgIds(
  maximum = MAX_GMAIL_CUSTOMER_UPDATE_ORGS_PER_RUN
): Promise<string[]> {
  const limit = Math.max(
    0,
    Math.min(MAX_GMAIL_CUSTOMER_UPDATE_ORGS_PER_RUN, Math.floor(maximum))
  );
  if (limit === 0) return [];
  const cursor = await readCursor();
  const result: string[] = [];
  const seen = new Set<string>();
  const append = (rows: Array<{ id: string }>) => {
    for (const row of rows) {
      if (seen.has(row.id) || result.length >= limit) continue;
      seen.add(row.id);
      result.push(row.id);
    }
  };
  if (cursor) {
    append(
      await prisma.organization.findMany({
        where: { id: { gt: cursor } },
        orderBy: { id: "asc" },
        take: limit,
        select: { id: true },
      })
    );
  }
  if (result.length < limit) {
    append(
      await prisma.organization.findMany({
        orderBy: { id: "asc" },
        take: limit - result.length,
        select: { id: true },
      })
    );
  }
  return result;
}

export async function persistGmailCustomerUpdateCursor(
  orgId: string
): Promise<void> {
  if (!ORG_ID_PATTERN.test(orgId)) return;
  await prisma.appConfig.upsert({
    where: { key: CURSOR_KEY },
    update: { value: orgId, isSecret: true },
    create: {
      key: CURSOR_KEY,
      value: orgId,
      isSecret: true,
    },
  });
}
