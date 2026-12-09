import { describe, it, expect, beforeAll, afterAll } from "vitest";
import prisma from "../db";
import { getLegacyDecisionsForEntity } from "./archive-reader";
import { HAS_DB, createOrg, dropOrg } from "./pricing.db.fixture";

/**
 * THE R13 ARCHIVE READER, AGAINST REAL POSTGRES.
 *
 * Seeded with RAW SQL `INSERT`, through the same `prisma` connection the
 * `pricing.db.fixture.ts` precedent uses for setup — this is deliberately the
 * OWNER connection, not `withOrg`, because on the LIVE database the R11
 * migration revokes INSERT/UPDATE/DELETE on all three archive tables from the
 * app role (`rls_app`): the only way any row could still exist in them is
 * because it was written before the flip, by whatever wrote through the table
 * when it was still named `AgentAction`/`NeedsAttentionItem`/`AttentionCommand`.
 * Seeding through the app role here would be testing an access path the
 * production system no longer has.
 *
 * Raw SQL rather than `prisma.agentActionArchive.create(...)`: the Prisma
 * client happily writes through either connection on a fresh disposable
 * cluster (no `rls_app` role exists there — see `archive-schema.db.test.ts`'s
 * own note on why the REVOKE cannot be asserted against a shadow/disposable
 * database), so a client `.create()` call would silently pass even if it
 * exercised a different code path than "seed a frozen archive". `INSERT`
 * is what actually happened to these rows in production.
 */

const RUN = `inboxr13_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG_A = `${RUN}a`;
const ORG_B = `${RUN}b`;

const d = HAS_DB ? describe : describe.skip;

async function insertAgentAction(
  orgId: string,
  id: string,
  opts: {
    entityType: string;
    entityId: string;
    status: string;
    decidedBy: string | null;
    decidedAt: Date | null;
    createdAt: Date;
    payload?: string;
  }
): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO "AgentActionArchive"
      (id, "orgId", agent, "actionType", "entityType", "entityId", payload, reasoning, status, "decidedBy", "decidedAt", "createdAt")
    VALUES
      (${id}, ${orgId}, 'ar-collections', 'send-dunning-email', ${opts.entityType}, ${opts.entityId},
       ${opts.payload ?? "{}"}, 'fixture reasoning', ${opts.status}, ${opts.decidedBy}, ${opts.decidedAt}, ${opts.createdAt})
  `;
}

async function insertItem(
  orgId: string,
  id: string,
  opts: { entityType: string; entityId: string; createdAt: Date; sourceId: string }
): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO "NeedsAttentionItemArchive"
      (id, "orgId", "sourceType", "sourceId", "sourceAgent", "sourceChannel", kind, "actionType",
       "entityType", "entityId", "reasonCode", "sourceStatus", "sourceFingerprint", "priorityRank",
       "priorityAt", "createdAt", "updatedAt")
    VALUES
      (${id}, ${orgId}, 'load', ${opts.sourceId}, 'verify', 'web', 'money-verify', 'verify.accept_parsed_value',
       ${opts.entityType}, ${opts.entityId}, 'fixture reason', 'Open', 'v1:fixture', 1,
       ${opts.createdAt}, ${opts.createdAt}, ${opts.createdAt})
  `;
}

async function insertCommand(
  orgId: string,
  id: string,
  opts: { itemId: string; requestId: string; status: string; actorUserId: string; createdAt: Date; resultCode?: string; resultJson?: string }
): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO "AttentionCommandArchive"
      (id, "orgId", "itemId", "requestId", "payloadHash", decision, "expectedVersion", "expectedFingerprint",
       status, "resultCode", "resultJson", "actorUserId", "actorChannel", "createdAt", "updatedAt")
    VALUES
      (${id}, ${orgId}, ${opts.itemId}, ${opts.requestId}, 'fixturehash', 'approve', 1, 'v1:fixture',
       ${opts.status}, ${opts.resultCode ?? null}, ${opts.resultJson ?? null}, ${opts.actorUserId}, 'web',
       ${opts.createdAt}, ${opts.createdAt})
  `;
}

beforeAll(async () => {
  if (!HAS_DB) return;
  await createOrg(ORG_A, `Inbox R13 archive ${ORG_A}`);
  await createOrg(ORG_B, `Inbox R13 archive ${ORG_B}`);

  const T = (min: number) => new Date(Date.UTC(2026, 0, 1, 0, min));

  // ORG A, entity fin_1 — the entity under test.
  await insertAgentAction(ORG_A, `${RUN}_aa_decided`, {
    entityType: "Financials",
    entityId: "fin_1",
    status: "Approved",
    decidedBy: "user_1",
    decidedAt: T(10),
    createdAt: T(1),
    payload: "x".repeat(400), // exercises the highlight() truncation
  });
  // Never decided — must NOT appear (decidedAt IS NULL).
  await insertAgentAction(ORG_A, `${RUN}_aa_proposed`, {
    entityType: "Financials",
    entityId: "fin_1",
    status: "Proposed",
    decidedBy: null,
    decidedAt: null,
    createdAt: T(2),
  });

  await insertItem(ORG_A, `${RUN}_item_decided`, {
    entityType: "Financials",
    entityId: "fin_1",
    sourceId: `${RUN}_src_1`,
    createdAt: T(3),
  });
  // Two commands on the same card — a lost-race retry, both must appear.
  await insertCommand(ORG_A, `${RUN}_cmd_1`, {
    itemId: `${RUN}_item_decided`,
    requestId: `${RUN}_req_1`,
    status: "Failed",
    actorUserId: "user_2",
    createdAt: T(5),
    resultCode: "lost_race",
  });
  await insertCommand(ORG_A, `${RUN}_cmd_2`, {
    itemId: `${RUN}_item_decided`,
    requestId: `${RUN}_req_2`,
    status: "Succeeded",
    actorUserId: "user_2",
    createdAt: T(20),
    resultCode: "ok",
    resultJson: '{"ok":true}',
  });

  // Never decided (zero commands) — must NOT appear.
  await insertItem(ORG_A, `${RUN}_item_open`, {
    entityType: "Financials",
    entityId: "fin_1",
    sourceId: `${RUN}_src_2`,
    createdAt: T(4),
  });

  // ORG A, a DIFFERENT entity — must NOT appear in fin_1's results.
  await insertAgentAction(ORG_A, `${RUN}_aa_other_entity`, {
    entityType: "Financials",
    entityId: "fin_2",
    status: "Dismissed",
    decidedBy: "user_1",
    decidedAt: T(9),
    createdAt: T(1),
  });

  // ORG B, the SAME entity id — must NOT leak into org A's results.
  await insertAgentAction(ORG_B, `${RUN}_aa_org_b`, {
    entityType: "Financials",
    entityId: "fin_1",
    status: "Approved",
    decidedBy: "user_9",
    decidedAt: T(11),
    createdAt: T(1),
  });
}, 30_000);

afterAll(async () => {
  if (!HAS_DB) return;
  // Children before parents (the item→command FK is RESTRICT — carried
  // verbatim from `rls-behavior-attention.test.ts`'s own teardown note): a
  // bare `dropOrg` cascade from `Organization` reaches `AttentionCommandArchive`
  // and `NeedsAttentionItemArchive` on two INDEPENDENT direct FK paths, and
  // Postgres's RESTRICT check on the item→command edge is not guaranteed to
  // lose that race.
  await prisma.$executeRaw`DELETE FROM "AttentionCommandArchive" WHERE "orgId" IN (${ORG_A}, ${ORG_B})`;
  await prisma.$executeRaw`DELETE FROM "NeedsAttentionItemArchive" WHERE "orgId" IN (${ORG_A}, ${ORG_B})`;
  await prisma.$executeRaw`DELETE FROM "AgentActionArchive" WHERE "orgId" IN (${ORG_A}, ${ORG_B})`;
  await dropOrg(ORG_A);
  await dropOrg(ORG_B);
});

d("getLegacyDecisionsForEntity — against a real, migrated database", () => {
  it("returns only DECIDED rows for the requested entity, newest-first, org-scoped", async () => {
    const decisions = await getLegacyDecisionsForEntity(ORG_A, {
      entityType: "Financials",
      entityId: "fin_1",
    });

    // 1 decided AgentActionArchive row + 2 AttentionCommandArchive rows.
    // Excludes: the Proposed AgentAction, the never-decided item, the other
    // entity's row, and org B's row.
    expect(decisions.map((d) => d.id).sort()).toEqual(
      [`${RUN}_aa_decided`, `${RUN}_cmd_1`, `${RUN}_cmd_2`].sort()
    );

    // Newest decidedAt first.
    expect(decisions.map((d) => d.id)).toEqual([`${RUN}_cmd_2`, `${RUN}_aa_decided`, `${RUN}_cmd_1`]);

    const agentActionEntry = decisions.find((d) => d.id === `${RUN}_aa_decided`)!;
    expect(agentActionEntry.source).toBe("agent-action");
    expect(agentActionEntry.actionType).toBe("send-dunning-email");
    expect(agentActionEntry.status).toBe("Approved");
    expect(agentActionEntry.decidedBy).toBe("user_1");
    expect(agentActionEntry.outcome).toBeNull();
    // Truncated, not the full 400-char blob.
    expect(agentActionEntry.payloadHighlight).not.toBeNull();
    expect(agentActionEntry.payloadHighlight!.length).toBeLessThan(400);
    expect(agentActionEntry.payloadHighlight).toMatch(/…$/);

    const commandEntry = decisions.find((d) => d.id === `${RUN}_cmd_2`)!;
    expect(commandEntry.source).toBe("attention-command");
    // Carried from the parent item — AttentionCommandArchive has no actionType column.
    expect(commandEntry.actionType).toBe("verify.accept_parsed_value");
    expect(commandEntry.status).toBe("Succeeded");
    expect(commandEntry.decidedBy).toBe("user_2");
    expect(commandEntry.outcome).toBe("ok");
    expect(commandEntry.payloadHighlight).toBe('{"ok":true}');
  });

  it("returns an empty array for an entity with no legacy history", async () => {
    const decisions = await getLegacyDecisionsForEntity(ORG_A, {
      entityType: "Financials",
      entityId: "fin_nonexistent",
    });
    expect(decisions).toEqual([]);
  });

  it("cross-org: the SAME entityType/entityId under a different org returns ITS OWN rows only", async () => {
    const decisions = await getLegacyDecisionsForEntity(ORG_B, {
      entityType: "Financials",
      entityId: "fin_1",
    });
    expect(decisions.map((d) => d.id)).toEqual([`${RUN}_aa_org_b`]);
  });
});
