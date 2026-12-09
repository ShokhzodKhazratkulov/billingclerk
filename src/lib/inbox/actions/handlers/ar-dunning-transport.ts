/**
 * THE ONE TRANSPORT SEAM for `ar.send_dunning`, and why it exists in production
 * code rather than as a mock.
 *
 * The remote lane's most expensive properties belong to the moment a byte
 * leaves the process: a socket that dies AFTER Gmail accepted the message
 * (`unknown` — must write history, must never re-send), a body-confirmed 429
 * (`failed` — provably nothing went out), and the ordinary accept. None of them
 * can be reached from outside the process, and none of them can be proven by a
 * test that replaces the HANDLER — that would prove the test's own fake works.
 *
 * So the seam sits at the narrowest possible point: the single call to
 * `sendGmailMessage`. Everything above it — the plan re-derive, the
 * `GmailSendAttempt` claim, the ledger finish, `classifyArSendFailure`,
 * `verifyOutcome`, `recordOutcome`, the executor's whole claim/stamp/settle
 * sandwich — is the REAL code path in the tests, running against real Postgres.
 * Only the network is fake.
 *
 * This repository has already been bitten by mock-shaped concurrency tests
 * passing against broken code (`ar-agent/fake-tx.fixture.ts`'s own header), and
 * `executor-claim.ts`'s `InboxExecutorHooks` is the same pattern for the same
 * reason: a seam that is `null` on every production path, that no route accepts,
 * and that exists so a real database can be driven through a window that is
 * otherwise microseconds wide.
 *
 * SERVER-ONLY.
 */
import "server-only";

import { sendGmailMessage } from "@/lib/gmail/send-message";

/** Exactly the shape `sendGmailMessage` resolves with: Gmail's OWN ids, from its
 *  own response body. `sendGmailMessage` only resolves when both parsed
 *  non-empty, which is what keeps `accepted` honest. */
export interface DunningSendResult {
  readonly id: string;
  readonly threadId: string;
}

export interface DunningSendRequest {
  readonly orgId: string;
  readonly connectionId: string;
  readonly to: string;
  readonly subject: string;
  readonly body: string;
}

export type DunningTransport = (request: DunningSendRequest) => Promise<DunningSendResult>;

const realTransport: DunningTransport = async (request) => {
  const sent = await sendGmailMessage({
    orgId: request.orgId,
    connectionId: request.connectionId,
    to: [request.to],
    subject: request.subject,
    body: request.body,
    // The dunning templates carry their own sign-off; appending the mailbox
    // signature would double it.
    includeSignature: false,
    attachments: [],
  });
  return { id: sent.id, threadId: sent.threadId };
};

let override: DunningTransport | null = null;

/** The transport the handler calls. `override` is `null` on every production
 *  path — nothing but a test ever sets it, and no route accepts it. */
export function dunningTransport(): DunningTransport {
  return override ?? realTransport;
}

/**
 * TEST ONLY. Returns a restore function, so a suite cannot leak a fake
 * transport into the next one — a leaked send fake would make a later test
 * "pass" without ever touching the code it is about.
 */
export function setDunningTransportForTest(transport: DunningTransport | null): () => void {
  const previous = override;
  override = transport;
  return () => {
    override = previous;
  };
}
