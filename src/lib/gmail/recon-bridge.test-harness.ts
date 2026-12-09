/**
 * recon-bridge.test.ts split harness — the PURE ledger shape, key/status
 * predicates and raw-message fixtures the drain suite builds its fake tenant
 * `tx` from. Extracted 2026-08-19 (release ← main inbox-program merge): unioning
 * both branches' suites pushed recon-bridge.test.ts past the 600-LOC ceiling
 * (docs/ENGINEERING_STANDARDS.md "Limits"), and the ratchet is not padded for
 * new growth.
 *
 * Deliberately contains NO `vi.mock()` / `vi.hoisted()` calls — mock
 * registration is per test file and must stay there (the same rule
 * gmail-message-intake.test-harness.ts's docstring spells out).
 */

export interface LedgerRow {
  id: string;
  orgId: string;
  gmailConnectionId: string;
  gmailMessageId: string;
  gmailThreadId: string;
  gmailHistoryId: string;
  status: string;
  attempts: number;
  lastErrorCode: string | null;
  processedAt: Date | null;
  updatedAt: Date;
}

export function ledgerKey(connectionId: string, messageId: string): string {
  return `${connectionId}:${messageId}`;
}

export function matchesStatus(
  actual: string,
  expected: string | { in: string[] } | undefined
): boolean {
  if (expected === undefined) return true;
  return typeof expected === "string"
    ? actual === expected
    : expected.in.includes(actual);
}

export function ref(index: number) {
  return { id: `message-${index}`, threadId: `thread-${index}` };
}

export function rawResponse(message: { id: string; threadId: string }) {
  return {
    id: message.id,
    threadId: message.threadId,
    labelIds: ["INBOX"],
    raw: Buffer.from(
      `From: payer@example.com\r\nMessage-ID: <${message.id}@example.com>\r\n\r\nPayment`
    ).toString("base64url"),
  };
}
