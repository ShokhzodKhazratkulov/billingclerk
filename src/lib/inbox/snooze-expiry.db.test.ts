import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { withOrg } from "../with-org";
import { HAS_DB, createOrg, dropOrg } from "./pricing.db.fixture";
import { itemFields, createItem } from "./spine-schema.db.fixture";
import { runInboxSnoozeExpirySweep } from "./snooze-expiry";

/** THE SNOOZE-EXPIRY SWEEP, against a real Postgres — the R4-ruling "expired
 *  snoozes return via THIS sweeper", and the 68/88 structural-kill invariant
 *  that `firstSeenAt` survives suppression. */

const RUN = `inboxr8se_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG = `${RUN}o`;
const NOW = new Date("2026-08-19T12:00:00.000Z");

beforeAll(async () => {
  if (!HAS_DB) return;
  await createOrg(ORG, `Inbox R8 snooze expiry ${ORG}`);
});

afterAll(async () => {
  if (!HAS_DB) return;
  await dropOrg(ORG);
});

async function readItem(id: string) {
  return withOrg(ORG, (tx) => tx.inboxItem.findUniqueOrThrow({ where: { id } }));
}

async function auditRows(entityId: string) {
  return withOrg(ORG, (tx) =>
    tx.auditLog.findMany({ where: { orgId: ORG, action: "inbox.snooze_expiry.restore", entityId } })
  );
}

describe.skipIf(!HAS_DB)("runInboxSnoozeExpirySweep", () => {
  it("restores an EXPIRED Suppressed item to Open, preserving firstSeenAt, with a critical audit", async () => {
    const id = `${RUN}_expired`;
    const firstSeenAt = new Date(NOW.getTime() - 10 * 24 * 60 * 60_000);
    const suppressedUntil = new Date(NOW.getTime() - 60_000); // already past.
    await createItem(
      ORG,
      itemFields(ORG, id, {
        state: "Suppressed",
        firstSeenAt,
        suppressedUntil,
        suppressReason: "snoozed: fixture reason",
      })
    );

    const summary = await runInboxSnoozeExpirySweep(ORG, NOW);
    expect(summary.scanned).toBe(1);
    expect(summary.restored).toBe(1);

    const item = await readItem(id);
    expect(item.state).toBe("Open");
    expect(item.suppressedUntil).toBeNull();
    expect(item.suppressReason).toBeNull();
    // THE STRUCTURAL-KILL INVARIANT: age accrues across a snooze.
    expect(item.firstSeenAt.getTime()).toBe(firstSeenAt.getTime());

    const audits = await auditRows(id);
    expect(audits).toHaveLength(1);
  });

  it("leaves a Suppressed item whose window has NOT yet expired untouched", async () => {
    const id = `${RUN}_not_yet`;
    const suppressedUntil = new Date(NOW.getTime() + 60 * 60_000); // still future.
    await createItem(ORG, itemFields(ORG, id, { state: "Suppressed", suppressedUntil }));

    const summary = await runInboxSnoozeExpirySweep(ORG, NOW);
    expect(summary.scanned).toBe(0);

    const item = await readItem(id);
    expect(item.state).toBe("Suppressed");
  });

  it("runs UNCONDITIONALLY — there is no mode parameter to gate it (unlike the closure verifier)", async () => {
    const id = `${RUN}_unconditional`;
    await createItem(
      ORG,
      itemFields(ORG, id, { state: "Suppressed", suppressedUntil: new Date(NOW.getTime() - 1000) })
    );
    // No `mode` option exists on this sweep's signature at all — restoring
    // visibility is never gated behind an enforce/report flag.
    const summary = await runInboxSnoozeExpirySweep(ORG, NOW, {});
    expect(summary.restored).toBe(1);
  });

  it("is IDEMPOTENT across a same-day re-run: a restored item is not re-processed", async () => {
    const id = `${RUN}_idempotent`;
    await createItem(
      ORG,
      itemFields(ORG, id, { state: "Suppressed", suppressedUntil: new Date(NOW.getTime() - 1000) })
    );

    const first = await runInboxSnoozeExpirySweep(ORG, NOW);
    expect(first.restored).toBe(1);

    const laterSameDay = new Date(NOW.getTime() + 30 * 60_000);
    const second = await runInboxSnoozeExpirySweep(ORG, laterSameDay);
    expect(second.scanned).toBe(0); // no longer Suppressed — out of scope.
    expect(second.restored).toBe(0);

    const audits = await auditRows(id);
    expect(audits).toHaveLength(1);
  });
});
