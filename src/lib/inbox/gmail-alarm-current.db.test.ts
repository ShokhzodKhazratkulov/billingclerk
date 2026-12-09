import { afterAll, beforeAll, describe, expect, it } from "vitest";
import prisma from "@/lib/db";
import { listInboxItems } from "./read";
import { inboxPriorityRank } from "./priority-rank";
import { HAS_DB, createOrg, dropOrg, ensureCursorSecret, seedItems } from "./pricing.db.fixture";

const RUN = `gmail_alarm_current_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG = `${RUN}_org`;
const CONNECTION = `${RUN}_connection`;
const ALARM = `${RUN}_alarm`;
const ADDRESS = `${RUN}@example.test`;
const PRIVATE_ADDRESS = `${RUN}_private@example.test`;

beforeAll(async () => {
  if (!HAS_DB) return;
  ensureCursorSecret();
  await createOrg(ORG, `Gmail alarm current ${RUN}`);
  await prisma.gmailConnection.create({
    data: {
      id: CONNECTION,
      orgId: ORG,
      googleAccountId: `${RUN}_google`,
      emailAddress: ADDRESS,
      scopes: "https://www.googleapis.com/auth/gmail.modify",
      connectedByUserId: `${RUN}_user`,
      status: "Active",
      watchExpiresAt: new Date(Date.now() - 3 * 60 * 60_000),
      lastSyncAt: new Date(Date.now() - 4 * 60 * 60_000),
    },
  });
  await seedItems(ORG, [{
    id: ALARM,
    over: {
      sourceAgent: "watch",
      sourceType: "pipeline-stream",
      kind: "pipeline_alarm",
      reasonCode: "unconfigured",
      entityType: "PipelineStream",
      entityId: "capability.gmail",
      priorityTier: "Pipeline",
      priorityRank: inboxPriorityRank("Pipeline"),
      proposedArgs: {
        capability: "gmail",
        mailboxes: [{ emailAddress: ADDRESS, status: "WatchLapsed" }],
      },
    },
  }]);
}, 120_000);

afterAll(async () => {
  if (HAS_DB) await dropOrg(ORG);
});

describe.skipIf(!HAS_DB)("current Gmail alarm display", () => {
  it("shows the live OAuth failure instead of the older watch-lapse snapshot", async () => {
    const first = await listInboxItems({ orgId: ORG, now: new Date() });
    expect(first.items[0].reasonCode).toContain("push watch has lapsed");
    expect(first.items[0].reasonCode).not.toContain(ADDRESS);

    // A second, private mailbox can fail while the first alert still holds the
    // dedupe slot. The org-wide card must reveal the new failure class only.
    await prisma.gmailConnection.create({
      data: {
        id: `${RUN}_private_connection`,
        orgId: ORG,
        googleAccountId: `${RUN}_private_google`,
        emailAddress: PRIVATE_ADDRESS,
        scopes: "https://www.googleapis.com/auth/gmail.modify",
        connectedByUserId: `${RUN}_other_user`,
        accessMode: "Private",
        status: "ReauthRequired",
        lastErrorCode: "oauth_invalid_grant",
        lastErrorAt: new Date(),
      },
    });
    const withPrivate = await listInboxItems({ orgId: ORG, now: new Date() });
    expect(withPrivate.items[0].reasonCode).toContain("needs to be reconnected");
    expect(withPrivate.items[0].reasonCode).not.toContain(PRIVATE_ADDRESS);
    expect(withPrivate.items[0].reasonCode).not.toContain(ADDRESS);

    await prisma.gmailConnection.update({
      where: { id: CONNECTION },
      data: { status: "ReauthRequired", lastErrorCode: "oauth_invalid_grant", lastErrorAt: new Date() },
    });
    const after = await listInboxItems({ orgId: ORG, now: new Date() });
    expect(after.items[0].reasonCode).toContain("needs to be reconnected");
    expect(after.items[0].reasonCode).toContain("mailbox owner");
    expect(after.items[0].reasonCode).not.toContain("push watch has lapsed");

    const stored = await prisma.inboxItem.findUniqueOrThrow({ where: { id: ALARM }, select: { proposedArgs: true } });
    expect(JSON.stringify(stored.proposedArgs)).toContain("WatchLapsed");

    // Production alarms also carry an AI judgment. Its display copy must use
    // the same current mailbox facts, rather than the stale saved snapshot.
    await prisma.inboxItem.update({
      where: { id: ALARM },
      data: { proposedArgs: {
        capability: "gmail",
        mailboxes: [{ emailAddress: ADDRESS, status: "WatchLapsed" }],
        aiJudgment: {
          attention: "review",
          summary: "Stale model copy",
          whyNow: "Stale reason",
          recommendedActionId: null,
          confidence: "low",
          modelId: "test-model",
          promptVersion: "inbox-card-judgment-v2",
          generatedAt: new Date().toISOString(),
          forVersion: 1,
          forFingerprint: "v1:fixture",
          forProposalHash: null,
        },
      } },
    });
    const judged = await listInboxItems({ orgId: ORG, now: new Date() });
    expect(judged.items[0].intelligence?.summary).toContain("needs to be reconnected");
    expect(judged.items[0].intelligence?.summary).not.toContain("Stale model copy");
    expect(JSON.stringify(judged.items[0].intelligence)).not.toContain(PRIVATE_ADDRESS);

    // The source can also recover before the scheduled watch closes the card.
    await prisma.gmailConnection.update({
      where: { id: CONNECTION },
      data: { status: "Active", watchExpiresAt: new Date(Date.now() + 24 * 60 * 60_000), lastErrorCode: null, lastErrorAt: null },
    });
    await prisma.gmailConnection.update({
      where: { id: `${RUN}_private_connection` },
      data: { status: "Active", watchExpiresAt: new Date(Date.now() + 24 * 60 * 60_000), lastErrorCode: null, lastErrorAt: null },
    });
    const recovered = await listInboxItems({ orgId: ORG, now: new Date() });
    expect(recovered.items[0].intelligence?.summary).toContain("status has recovered");
    expect(recovered.items[0].intelligence?.summary).not.toContain("needs to be reconnected");

    await prisma.inboxItem.update({
      where: { id: ALARM },
      data: { state: "Resolved", resolvedAt: new Date(), outcomeCode: "pipeline_recovered" },
    });
    const history = await listInboxItems({ orgId: ORG, now: new Date(), filters: { view: "activity" } });
    expect(history.items[0].intelligence?.summary).toContain("push watch has lapsed");
    expect(JSON.stringify(history.items[0])).not.toContain(ADDRESS);
    expect(JSON.stringify(history.items[0])).not.toContain(PRIVATE_ADDRESS);
  });
});
