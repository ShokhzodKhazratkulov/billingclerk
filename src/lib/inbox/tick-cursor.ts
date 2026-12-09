/**
 * THE TICK'S DURABLE FAIRNESS CURSOR and the org page it produces.
 *
 * Split out of `./tick.ts` for the 600-LOC ceiling. The reasoning it implements
 * is DEFECT_LOG D-2026-0719-9's standing prevention: a fan-out that always
 * starts at the same tenant and runs until the platform kills it serves the same
 * early orgs every pass while the tail starves. So org selection is an `id asc`
 * keyset walk from a cursor that is checkpointed after EVERY completed org, and
 * the next invocation resumes at the tail this one stopped at.
 *
 * BOTH ACCESSORS FAIL OPEN, DELIBERATELY. Losing a checkpoint costs FAIRNESS,
 * never correctness: a failed read degrades to "start from the beginning" and a
 * failed write means the next tick re-serves this page. Neither may cancel the
 * tick — the schedules' own leases are what prevent duplicate work, not the
 * cursor.
 */
import "server-only";

import prisma from "@/lib/db";
import { captureError } from "@/lib/observe";

/** Durable fairness cursor — the same `AppConfig` store the Gmail maintenance
 *  crons and `reconcile-sweep.ts` already use for exactly this. */
export const INBOX_TICK_CURSOR_KEY = "cron:inbox-tick:org-cursor";

/** One page of tenants per invocation; the cursor is what makes that fair. */
export const INBOX_TICK_MAX_ORGS_PER_RUN = 200;

/** `withOrg`'s own charset, applied to the STORED cursor before it becomes a
 *  query bound: a corrupted row degrades to "start from the beginning", never
 *  to a malformed predicate. */
const ORGANIZATION_ID_PATTERN = /^[A-Za-z0-9_-]{1,200}$/;

export async function readCursor(cursorKey: string): Promise<string | null> {
  try {
    const row = await prisma.appConfig.findUnique({
      where: { key: cursorKey },
      select: { value: true },
    });
    return row && ORGANIZATION_ID_PATTERN.test(row.value) ? row.value : null;
  } catch (e) {
    captureError(e, { scope: "cron.inbox-tick.cursor_read" });
    return null;
  }
}

/** `orgId === null` clears the cursor — the wrap, meaning every tenant has been
 *  swept at least once since the previous wrap. */
export async function writeCursor(cursorKey: string, orgId: string | null): Promise<void> {
  try {
    if (orgId === null) {
      await prisma.appConfig.deleteMany({ where: { key: cursorKey } });
      return;
    }
    await prisma.appConfig.upsert({
      where: { key: cursorKey },
      update: { value: orgId, isSecret: true },
      create: { key: cursorKey, value: orgId, isSecret: true },
    });
  } catch (e) {
    captureError(e, { scope: "cron.inbox-tick.cursor_write", extra: { orgId } });
  }
}

/**
 * The org page for this tick: everything after the cursor, wrapping to the head
 * of the table when the tail is shorter than the page.
 *
 * SANCTIONED UNSCOPED READ. `Organization` is the tenant table itself, not a
 * tenant-scoped one; a cron that fans out over tenants must enumerate them
 * outside any org scope, exactly as `reconcile-sweep.ts` and the billing /
 * verify crons do.
 */
export async function selectOrgPage(
  maxOrgs: number,
  cursorKey: string,
  onlyOrgId?: string
): Promise<{ orgIds: string[]; reachedEnd: boolean }> {
  if (onlyOrgId) return { orgIds: [onlyOrgId], reachedEnd: false };
  const after = await readCursor(cursorKey);
  const tail = await prisma.organization.findMany({
    ...(after === null ? {} : { where: { id: { gt: after } } }),
    select: { id: true },
    orderBy: { id: "asc" },
    take: maxOrgs,
  });
  const orgIds = tail.map((o) => o.id);
  const reachedEnd = tail.length < maxOrgs;
  if (after !== null && reachedEnd) {
    // Wrap inside the SAME run, so a deployment with fewer orgs than the page
    // size still sweeps everyone on every pass. Head rows are de-duplicated
    // against the tail just taken.
    const head = await prisma.organization.findMany({
      select: { id: true },
      orderBy: { id: "asc" },
      take: maxOrgs - tail.length,
    });
    const seen = new Set(orgIds);
    for (const { id } of head) if (!seen.has(id)) orgIds.push(id);
  }
  return { orgIds, reachedEnd };
}
