import { afterAll, beforeAll, describe, expect, it } from "vitest";
import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import { RECON_NEEDS_REVIEW_ACTION, RECON_SOURCE_AGENT } from "./constants";
import { getEvidenceQueue } from "./evidence-queue";
import { getUnparsedBacklog } from "./evidence-backlog";

const HAS_DB = Boolean(process.env.DATABASE_URL);
const orgId = `orgevnoise${process.pid}${Date.now()}`;
const now = new Date();
const idFor = (label: string) => `${orgId}-${label}`;

async function seed(id: string, state: string, outcomeCode: string | null) {
  await withOrg(orgId, (tx) =>
    tx.inboxItem.create({
      data: {
        id: idFor(id),
        orgId,
        threadId: `v1:${orgId}:item:${idFor(id)}`,
        graphKey: "recon-sweep",
        graphVersion: "test",
        sourceType: "gmail-message",
        sourceId: `gmail:${orgId}:${idFor(id)}`,
        sourceAgent: RECON_SOURCE_AGENT,
        sourceChannel: "agent",
        kind: RECON_NEEDS_REVIEW_ACTION,
        reasonCode: "no_payment_line",
        entityType: "Document",
        entityId: `document-${idFor(id)}`,
        proposedArgs: { from: "marketing@example.test", subject: id },
        proposedBy: "rule",
        priorityRank: 100,
        priorityAt: now,
        sourceFingerprint: `v1:${"a".repeat(64)}`,
        state,
        outcomeCode,
        resolvedAt: state === "Resolved" ? now : null,
      },
    })
  );
}

beforeAll(async () => {
  if (!HAS_DB) return;
  await withOrg(orgId, (tx) =>
    tx.organization.create({ data: { id: orgId, name: "Evidence noise visibility QA" } })
  );
  await seed("open-review", "Open", null);
  await seed("expired-unreviewed", "Resolved", null);
  await seed("classified-noise", "Resolved", "reclassified_noise");
  await seed("refetched-noise", "Resolved", "noise_rules_tightened");
  await seed("reopened-review", "Open", "reclassified_noise");
});

afterAll(async () => {
  if (HAS_DB) await prisma.$disconnect();
});

describe.skipIf(!HAS_DB)("resolved noise is not an evidence exception", () => {
  it("keeps open and truly expired review rows while excluding reclassified mail from both views", async () => {
    const queue = await getEvidenceQueue(orgId, { limit: 20 });
    expect(queue.total).toBe(3);
    expect(queue.rows.map((row) => [row.id, row.status])).toEqual(
      expect.arrayContaining([
        [`nr:${idFor("open-review")}`, "needs_review"],
        [`nr:${idFor("expired-unreviewed")}`, "expired"],
        [`nr:${idFor("reopened-review")}`, "needs_review"],
      ])
    );
    expect(queue.rows.map((row) => row.id)).not.toContain(`nr:${idFor("classified-noise")}`);
    expect(queue.rows.map((row) => row.id)).not.toContain(`nr:${idFor("refetched-noise")}`);

    const expired = await getEvidenceQueue(orgId, { status: "expired", limit: 20 });
    expect(expired.rows.map((row) => row.id)).toEqual([`nr:${idFor("expired-unreviewed")}`]);

    const backlog = await getUnparsedBacklog(orgId);
    expect(backlog).toMatchObject([
      { domain: "example.test", openCount: 2, expiredCount: 1, count: 3 },
    ]);
  });
});
