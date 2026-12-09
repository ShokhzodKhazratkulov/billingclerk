import "server-only";

import type { OrgSession } from "@/lib/require-auth";
import { logAction } from "@/lib/audit";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";
import type { LoadboardRosterResponse } from "@/lib/loadboard-roster-shared";

const rosterKey = (orgId: string) => `loadboard_roster:${orgId}`;

export class InvalidLoadboardRosterError extends Error {
  constructor() {
    super("One or more selected drivers are unavailable");
    this.name = "InvalidLoadboardRosterError";
  }
}

function parseRoster(value: string): string[] | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.some((id) => typeof id !== "string")) {
      return null;
    }
    return [...new Set(parsed)];
  } catch (error) {
    captureError(error, { scope: "loadboard-roster.parse" });
    return null;
  }
}

/** Absent or invalid legacy data defaults to all active drivers. */
export async function getLoadboardRoster(orgId: string): Promise<LoadboardRosterResponse> {
  return withOrg(orgId, async (tx) => {
    const row = await tx.appConfig.findUnique({
      where: { key: rosterKey(orgId) },
      select: { value: true },
    });
    return { driverIds: row ? parseRoster(row.value) : null };
  });
}

/** Persist a curated roster after proving every id is an active driver in-org. */
export async function setLoadboardRoster(
  actor: OrgSession,
  driverIds: string[]
): Promise<LoadboardRosterResponse> {
  const normalized = [...new Set(driverIds)].sort();
  return withOrg(actor.orgId, async (tx) => {
    const matched = normalized.length === 0
      ? []
      : await tx.driver.findMany({
          where: {
            orgId: actor.orgId,
            id: { in: normalized },
            // prisma-not-ok: Driver.status is schema-required with an Active default.
            status: { not: "Inactive" },
          },
          select: { id: true },
        });
    if (matched.length !== normalized.length) throw new InvalidLoadboardRosterError();

    await tx.appConfig.upsert({
      where: { key: rosterKey(actor.orgId) },
      create: {
        id: crypto.randomUUID(),
        key: rosterKey(actor.orgId),
        value: JSON.stringify(normalized),
        isSecret: false,
        updatedAt: new Date(),
      },
      update: { value: JSON.stringify(normalized), updatedAt: new Date() },
    });
    await logAction(
      actor,
      {
        action: "loadboard.roster.update",
        entityType: "AppConfig",
        entityId: rosterKey(actor.orgId),
        changes: { after: { driverIds: normalized } },
        route: "/api/loadboard-roster",
      },
      tx
    );
    return { driverIds: normalized };
  });
}
