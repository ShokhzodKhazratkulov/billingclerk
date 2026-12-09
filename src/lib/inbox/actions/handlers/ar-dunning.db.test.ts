import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { GmailConnectionError } from "@/lib/gmail/client-error";
import { executeInboxAction } from "../../executor";
import { setDunningTransportForTest } from "./ar-dunning-transport";
import {
  FINGERPRINT,
  HAS_DB,
  NOW,
  ORG_ID,
  USER_EMAIL,
  USER_ID,
  closeFixture,
  commandsForItem,
  itemRow,
  openFixture,
} from "./recon-money.db.fixture";
import {
  dunningEventsForInvoice,
  dunningEventsForSend,
  seedDunningWorld,
  sendAttemptsForOrg,
} from "./ar-dunning.db.fixture";

/**
 * `ar.send_dunning` — THE FULL REMOTE LANE, executing, against real Postgres.
 *
 * ONLY THE NETWORK IS FAKE (`./ar-dunning-transport.ts`, one seam at the single
 * `sendGmailMessage` call). Everything else is the real path: the live plan
 * re-derive against `Financials`, the real `evaluateArSendEligibility` gate, the
 * real `GmailSendAttempt` claim/finish ledger, the real
 * `classifyArSendFailure`, the real `verifyOutcome` read-back, the real
 * `recordOutcome` inside TX B, and the executor's real claim → stamp → send →
 * verify → settle sandwich.
 *
 * THE CASE THAT MATTERS MOST is the third one: a socket that dies AFTER Gmail
 * accepted the message. The pre-panel shape wrote NO `DunningEvent` for it, and
 * because `unknown` counts toward the AR cooldown and the blast cap
 * (`ar-agent/outcome.ts`), that silence made the proposer re-offer the same rung
 * the next day — the broker dunned twice for one delivered email.
 */

const actor = {
  orgId: ORG_ID,
  userId: USER_ID,
  email: USER_EMAIL,
  role: "owner",
  channel: "web" as const,
  clientId: null,
  grantId: null,
};

let restore: (() => void) | null = null;

function send(itemId: string, requestId: string) {
  return executeInboxAction({
    orgId: ORG_ID,
    actor,
    itemId,
    actionId: "ar.send_dunning",
    requestId,
    args: {},
    expectedVersion: 1,
    expectedFingerprint: FINGERPRINT,
    now: NOW,
  });
}

beforeAll(async () => {
  if (!HAS_DB) return;
  await openFixture();
});
afterEach(() => {
  restore?.();
  restore = null;
});
afterAll(async () => {
  if (!HAS_DB) return;
  await closeFixture();
});

describe.skipIf(!HAS_DB)("ar.send_dunning — accepted", () => {
  it("sends, writes ONE accepted DunningEvent per covered invoice, and resolves from the read-back", async () => {
    const world = await seedDunningWorld({ grossCents: 240_000 });
    const seen: { to: string; subject: string; body: string }[] = [];
    restore = setDunningTransportForTest(async (request) => {
      seen.push({ to: request.to, subject: request.subject, body: request.body });
      return { id: "gmail-msg-1", threadId: "gmail-thread-1" };
    });

    const result = await send(world.itemId, `dun-ok-${world.itemId}`);

    expect(result).toMatchObject({
      outcome: "succeeded",
      resultCode: "ok",
      outcomeVerified: true,
      itemState: "Resolved",
    });

    // THE MESSAGE WAS RE-RENDERED FROM LIVE ROWS, not replayed from the stored
    // draft: the fixture's placeholder prose never reaches the wire.
    expect(seen).toHaveLength(1);
    expect(seen[0].to).toBe(world.toEmail);
    expect(seen[0].subject).not.toContain("stored draft");
    expect(seen[0].body).not.toContain("stored draft");
    // The canonical invoice table is machine-rendered, so the live amount is in it.
    expect(seen[0].body).toContain("2,400.00");

    const [command] = await commandsForItem(world.itemId);
    const events = await dunningEventsForSend(command.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      outcome: "accepted",
      channel: "email",
      financialsId: world.financialsId,
      customerId: world.customerId,
      // ITS OWN ladder level, never the broker statement's MAX.
      level: 2,
      gmailMessageId: "gmail-msg-1",
      gmailThreadId: "gmail-thread-1",
      errorCode: null,
    });
    expect(events[0].sendAttemptId).not.toBeNull();

    // The transport ledger tells the same story.
    const attempts = await sendAttemptsForOrg();
    const attempt = attempts.find((a) => a.id === events[0].sendAttemptId);
    expect(attempt?.status).toBe("Sent");
    expect(attempt?.gmailMessageId).toBe("gmail-msg-1");

    const item = await itemRow(world.itemId);
    expect(item.state).toBe("Resolved");
    expect(item.executionState).toBe("Verified");
    expect(item.outcomeCode).toBe("dunning_sent");
    // The lease is cleared on settle — a non-sending row must never carry one.
    expect(item.sendLeaseExpiresAt).toBeNull();

    // WHICH AUTHORIZATION APPROVED IT, answerable from the command receipt alone.
    const receipt = JSON.parse(command.resultJson ?? "{}") as Record<string, unknown>;
    expect(receipt.authorizationVersion).toBe(3);
    expect(receipt.connectionId).toBe(world.connectionId);
    expect(receipt.authorizedByUserId).toBe(USER_ID);
    expect(command.dispatchedAt).not.toBeNull();
  });

  it("REPLAYS a retried key without a second network call", async () => {
    const world = await seedDunningWorld();
    let calls = 0;
    restore = setDunningTransportForTest(async () => {
      calls += 1;
      return { id: `m-${calls}`, threadId: `t-${calls}` };
    });
    const requestId = `dun-replay-${world.itemId}`;
    const first = await send(world.itemId, requestId);
    const second = await send(world.itemId, requestId);

    expect(first).toMatchObject({ outcome: "succeeded", replayed: false });
    expect(second).toMatchObject({ replayed: true });
    expect(calls).toBe(1);
    expect(await commandsForItem(world.itemId)).toHaveLength(1);
    expect(await dunningEventsForInvoice(world.financialsId)).toHaveLength(1);
  });

  it("sends the live collectible balance after a partial receipt", async () => {
    const world = await seedDunningWorld({
      grossCents: 240_000,
      paidAmountCents: 60_000,
    });
    const bodies: string[] = [];
    restore = setDunningTransportForTest(async (request) => {
      bodies.push(request.body);
      return { id: "gmail-partial", threadId: "gmail-partial-thread" };
    });

    const result = await send(world.itemId, `dun-partial-${world.itemId}`);

    expect(result).toMatchObject({ outcome: "succeeded", resultCode: "ok" });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain("1,800.00");
    expect(bodies[0]).not.toContain("2,400.00");
  });
});

describe.skipIf(!HAS_DB)("ar.send_dunning — the socket dies AFTER Gmail accepted", () => {
  it("settles Unknown and STILL writes the unknown DunningEvent that suppresses a duplicate chase", async () => {
    const world = await seedDunningWorld({ grossCents: 180_000 });
    restore = setDunningTransportForTest(async () => {
      // A read timeout on the response: the request body was fully written, so
      // Gmail may well have accepted it. `isAmbiguousGmailSendFailure` keeps this
      // shape ambiguous, which is the whole point.
      throw new GmailConnectionError(
        "socket closed after the request was fully written",
        "google_error",
        { requestStage: "dispatch" }
      );
    });

    const result = await send(world.itemId, `dun-unknown-${world.itemId}`);

    expect(result).toMatchObject({
      outcome: "unknown",
      status: "Unknown",
      resultCode: "outcome_unknown",
    });

    // ── THE PANEL FINDING, PINNED ──────────────────────────────────────────
    // History EXISTS for an ambiguous send. `unknown` is in
    // OUTCOMES_POSSIBLY_REACHING_BROKER, so it starts the 4-day cooldown and
    // spends a blast-cap slot — without ratcheting the ladder, because it is NOT
    // in the reaching set. Writing nothing (the pre-fix shape) let the proposer
    // re-offer the same rung and double-dun the broker.
    const [command] = await commandsForItem(world.itemId);
    const events = await dunningEventsForSend(command.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      outcome: "unknown",
      channel: "email",
      financialsId: world.financialsId,
      level: 2,
      // NO provider ids on an unverified send — the row must not carry evidence
      // it does not have.
      gmailMessageId: null,
      gmailThreadId: null,
    });
    expect(events[0].errorCode).not.toBeNull();
    // The ledger row is Unknown too, and it holds the attempt this event names.
    const attempts = await sendAttemptsForOrg();
    expect(attempts.find((a) => a.id === events[0].sendAttemptId)?.status).toBe("Unknown");

    // The item is BLOCKED and visible — never resolved, never retried.
    const item = await itemRow(world.itemId);
    expect(item.state).toBe("Blocked");
    expect(item.executionState).toBe("Unverified");
    expect(item.resolvedAt).toBeNull();
    expect(item.blockedReason).toMatch(/read-back|not known/);
    expect(command.status).toBe("Unknown");
  });
});

describe.skipIf(!HAS_DB)("ar.send_dunning — Gmail refused outright", () => {
  it("settles Failed with a failed DunningEvent and no provider ids", async () => {
    const world = await seedDunningWorld({ grossCents: 90_000 });
    restore = setDunningTransportForTest(async () => {
      // A 429 GMAIL ITSELF wrote, with its own machine-readable reason: the only
      // shape `classifyArSendFailure` will call a provable non-send.
      throw new GmailConnectionError("rate limit exceeded", "google_error", {
        requestStage: "response",
        providerHttpStatus: 429,
        providerReason: "rateLimitExceeded",
      });
    });

    const result = await send(world.itemId, `dun-failed-${world.itemId}`);
    expect(result).toMatchObject({ outcome: "failed", status: "Failed", resultCode: "effect_failed" });

    const [command] = await commandsForItem(world.itemId);
    const events = await dunningEventsForSend(command.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      outcome: "failed",
      gmailMessageId: null,
      gmailThreadId: null,
    });
    expect(events[0].errorCode).toBe("gmail_rate_limited");
    const item = await itemRow(world.itemId);
    expect(item.state).toBe("Blocked");
    expect(item.resolvedAt).toBeNull();
  });
});

describe.skipIf(!HAS_DB)("ar.send_dunning — the refusals that never reach the wire", () => {
  it("REFUSES when the standing send authorization is disabled", async () => {
    const world = await seedDunningWorld({ authorizationEnabled: false });
    let called = false;
    restore = setDunningTransportForTest(async () => {
      called = true;
      return { id: "x", threadId: "y" };
    });

    const result = await send(world.itemId, `dun-noauth-${world.itemId}`);
    expect(result).toMatchObject({ outcome: "rejected", resultCode: "stale_content" });
    expect(called).toBe(false);
    // "Our grant lapsed" is a fact about US, not about the broker — so it writes
    // NO ladder trace at all.
    expect(await dunningEventsForInvoice(world.financialsId)).toHaveLength(0);
    // No TRANSPORT ledger row for THIS decision either — the refusal happens in
    // the claim, before `claimGmailSend` is reached. (The reader is org-wide, so
    // it is filtered to this command's own request id rather than asserted
    // empty: earlier tests in this file legitimately left their own attempts.)
    const [command] = await commandsForItem(world.itemId);
    const attempts = await sendAttemptsForOrg();
    expect(attempts.filter((a) => a.requestId === `inbox-dunning:${command.id}`)).toHaveLength(0);
    expect((await itemRow(world.itemId)).blockedReason).toMatch(/authorization/);
  });

  it("REFUSES a broker whose email was parsed from a document, not confirmed by a human", async () => {
    const world = await seedDunningWorld({ parsedEmail: true });
    let called = false;
    restore = setDunningTransportForTest(async () => {
      called = true;
      return { id: "x", threadId: "y" };
    });
    const result = await send(world.itemId, `dun-parsed-${world.itemId}`);
    expect(result).toMatchObject({ outcome: "rejected", resultCode: "stale_content" });
    expect(called).toBe(false);
    expect((await itemRow(world.itemId)).blockedReason).toMatch(/parsed from a document/);
  });

  it("REFUSES to email an amount the ledger no longer holds", async () => {
    // The stored draft quotes $2,400 while the invoice now bills $2,000. Sending
    // it would be a written demand for money we are not owed.
    const world = await seedDunningWorld({ grossCents: 200_000, draftGrossOverrideCents: 240_000 });
    let called = false;
    restore = setDunningTransportForTest(async () => {
      called = true;
      return { id: "x", threadId: "y" };
    });
    const result = await send(world.itemId, `dun-drift-${world.itemId}`);
    expect(result).toMatchObject({ outcome: "rejected", resultCode: "stale_content" });
    expect(called).toBe(false);
    expect((await itemRow(world.itemId)).blockedReason).toMatch(/no longer holds/);
  });

  it("REFUSES when the covered invoice was paid behind the draft", async () => {
    const world = await seedDunningWorld({ paid: true });
    let called = false;
    restore = setDunningTransportForTest(async () => {
      called = true;
      return { id: "x", threadId: "y" };
    });
    const result = await send(world.itemId, `dun-paid-${world.itemId}`);
    expect(result).toMatchObject({ outcome: "rejected", resultCode: "stale_content" });
    expect(called).toBe(false);
    expect((await itemRow(world.itemId)).blockedReason).toMatch(/no longer chaseable/);
  });
});
