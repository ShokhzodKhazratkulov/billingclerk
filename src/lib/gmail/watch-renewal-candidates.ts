/**
 * Cursorized, tenant-fair candidate selection for Gmail maintenance.
 */
import "server-only";
import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import { GMAIL_CONNECTION_STATUSES } from "@/lib/gmail/types";

export const MAX_GMAIL_WATCH_RENEWAL_ORGS_PER_RUN = 500;
export const MAX_GMAIL_HISTORY_CATCHUP_ORGS_PER_RUN = 250;

const ORGANIZATION_PAGE_SIZE = 50;
const WATCH_RENEWAL_CURSOR_KEY = "cron:gmail-watch-renewal:org-cursor";
const HISTORY_CATCHUP_CURSOR_KEY = "cron:gmail-history-catchup:org-cursor";
const ORGANIZATION_ID_PATTERN = /^[A-Za-z0-9_-]{1,200}$/;

export interface GmailWatchRenewalCandidate {
  orgId: string;
  connectionId: string;
}

export interface GmailHistoryCatchUpCandidate {
  orgId: string;
  connectionId: string;
  historyId: string | null;
}

export interface CandidateCollection<T> {
  candidates: T[];
  orgsScanned: number;
  lastScannedOrgId: string | null;
  stoppedEarly: boolean;
}

async function readOrganizationCursor(key: string): Promise<string | null> {
  const row = await prisma.appConfig.findUnique({
    where: { key },
    select: { value: true },
  });
  return row && ORGANIZATION_ID_PATTERN.test(row.value) ? row.value : null;
}

async function writeOrganizationCursor(
  key: string,
  orgId: string
): Promise<void> {
  await prisma.appConfig.upsert({
    where: { key },
    update: { value: orgId, isSecret: true },
    create: { key, value: orgId, isSecret: true },
  });
}

/**
 * Select one mailbox per tenant first, then round-robin additional mailboxes
 * only after a complete organization cycle.
 */
async function collectTenantCandidates<T extends { connectionId: string }>(
  args: {
    cursorKey: string;
    limit: number;
    maxOrgs: number;
    findConnections: (orgId: string, take: number) => Promise<T[]>;
    shouldContinue?: () => boolean;
  }
): Promise<CandidateCollection<T & { orgId: string }>> {
  const candidates: (T & { orgId: string })[] = [];
  const scannedOrgIds = new Set<string>();
  const scannedOrgOrder: string[] = [];
  const connectionPools = new Map<string, T[]>();
  let afterId = await readOrganizationCursor(args.cursorKey);
  let lastScannedOrgId: string | null = null;
  let wrapped = false;
  let completedCycle = false;
  let stoppedEarly = false;

  while (
    scannedOrgIds.size < args.maxOrgs &&
    candidates.length < args.limit
  ) {
    if (args.shouldContinue && !args.shouldContinue()) {
      stoppedEarly = true;
      break;
    }
    const take = Math.min(
      ORGANIZATION_PAGE_SIZE,
      args.maxOrgs - scannedOrgIds.size
    );
    const orgs = await prisma.organization.findMany({
      ...(afterId ? { where: { id: { gt: afterId } } } : {}),
      select: { id: true },
      orderBy: { id: "asc" },
      take,
    });
    if (orgs.length === 0) {
      if (wrapped) {
        completedCycle = true;
        break;
      }
      wrapped = true;
      afterId = null;
      continue;
    }

    let reachedPriorPage = false;
    for (const { id: orgId } of orgs) {
      if (args.shouldContinue && !args.shouldContinue()) {
        stoppedEarly = true;
        break;
      }
      if (scannedOrgIds.has(orgId)) {
        reachedPriorPage = true;
        completedCycle = true;
        break;
      }
      scannedOrgIds.add(orgId);
      scannedOrgOrder.push(orgId);
      afterId = orgId;
      lastScannedOrgId = orgId;

      const connections = await args.findConnections(orgId, args.limit);
      connectionPools.set(orgId, connections);
      const first = connections[0];
      if (first) candidates.push({ ...first, orgId });
      if (
        candidates.length >= args.limit ||
        scannedOrgIds.size >= args.maxOrgs
      ) {
        break;
      }
    }
    if (reachedPriorPage || stoppedEarly) break;
    if (orgs.length < take) {
      if (wrapped) {
        completedCycle = true;
        break;
      }
      wrapped = true;
      afterId = null;
    }
  }

  if (completedCycle && candidates.length < args.limit) {
    for (let depth = 1; candidates.length < args.limit; depth += 1) {
      let foundAtDepth = false;
      for (const orgId of scannedOrgOrder) {
        const connection = connectionPools.get(orgId)?.[depth];
        if (!connection) continue;
        candidates.push({ ...connection, orgId });
        foundAtDepth = true;
        if (candidates.length >= args.limit) break;
      }
      if (!foundAtDepth) break;
    }
  }

  return {
    candidates,
    orgsScanned: scannedOrgIds.size,
    lastScannedOrgId,
    stoppedEarly,
  };
}

export async function collectRenewalCandidates(args: {
  dueBy: Date;
  limit: number;
  shouldContinue?: () => boolean;
}): Promise<CandidateCollection<GmailWatchRenewalCandidate>> {
  return collectTenantCandidates({
    cursorKey: WATCH_RENEWAL_CURSOR_KEY,
    limit: args.limit,
    maxOrgs: MAX_GMAIL_WATCH_RENEWAL_ORGS_PER_RUN,
    shouldContinue: args.shouldContinue,
    findConnections: async (orgId, take) => {
      const connections = await withOrg(orgId, (tx) =>
        tx.gmailConnection.findMany({
          where: {
            orgId,
            status: GMAIL_CONNECTION_STATUSES.ACTIVE,
            OR: [
              { watchExpiresAt: null },
              { watchExpiresAt: { lte: args.dueBy } },
            ],
          },
          orderBy: [
            { lastErrorAt: { sort: "asc", nulls: "first" } },
            { watchExpiresAt: { sort: "asc", nulls: "first" } },
            { createdAt: "asc" },
            { id: "asc" },
          ],
          select: { id: true },
          take,
        })
      );
      return connections.map(({ id }) => ({ connectionId: id }));
    },
  });
}

export async function collectCatchUpCandidates(
  limit: number,
  shouldContinue?: () => boolean
): Promise<CandidateCollection<GmailHistoryCatchUpCandidate>> {
  return collectTenantCandidates({
    cursorKey: HISTORY_CATCHUP_CURSOR_KEY,
    limit,
    maxOrgs: MAX_GMAIL_HISTORY_CATCHUP_ORGS_PER_RUN,
    shouldContinue,
    findConnections: async (orgId, take) => {
      const connections = await withOrg(orgId, (tx) =>
        tx.gmailConnection.findMany({
          where: { orgId, status: GMAIL_CONNECTION_STATUSES.ACTIVE },
          // lastSyncAt is an attempt timestamp in existing manual sync code;
          // moving it on completion/defer rotates large tenants fairly.
          orderBy: [
            { lastSyncAt: { sort: "asc", nulls: "first" } },
            { createdAt: "asc" },
            { id: "asc" },
          ],
          select: { id: true, historyId: true },
          take,
        })
      );
      return connections.map(({ id, historyId }) => ({
        connectionId: id,
        historyId,
      }));
    },
  });
}

export function persistRenewalCursor(orgId: string): Promise<void> {
  return writeOrganizationCursor(WATCH_RENEWAL_CURSOR_KEY, orgId);
}

export function persistCatchUpCursor(orgId: string): Promise<void> {
  return writeOrganizationCursor(HISTORY_CATCHUP_CURSOR_KEY, orgId);
}
