import { vi } from "vitest";
import { createHash } from "node:crypto";
import { inboxDedupeKey } from "@/lib/inbox/contract";

/**
 * Shared mock state and RFC 822 fixture builders for the connected Gmail API
 * message-intake tests. The tests hand raw MIME bytes directly to the same
 * one-message function used by the OAuth push bridge.
 *
 * IMPORTANT (mock hoisting): vitest hoists `vi.mock(...)` calls to the very top of the file
 * they appear in, and mock registration is PER TEST FILE. This module intentionally contains
 * NO `vi.mock()` calls itself — each split file registers its own full set of `vi.mock()`
 * calls, with factories that close over the `vi.fn()` instances and mutable state exported
 * here. That is safe because ES module imports are resolved and evaluated BEFORE the importing
 * file's own top-level statements run (including its hoisted `vi.mock()` calls): this harness
 * module fully executes first (as a dependency), so by the time a split file's `vi.mock()`
 * factory actually runs (lazily, on first import of the mocked module), every binding it closes
 * over is already initialized. Verified empirically by running the split files together.
 */

/** Real sha256 (mirrors @/lib/content-hash) so the fake upload/dedupe path keys on the same
 *  hash archiveEmailOnce computes from the raw bytes. */
export const sha256Hex = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

// ── Mock fn instances — imported + closed over by each split file's own vi.mock() calls ──
export const intakeEvidence = vi.fn();
export const intakeDrafts = vi.fn();
export const agentIntakeEmail = vi.fn();
export const readAttachmentDocument = vi.fn();
export const readPdfText = vi.fn();
export const uploadDocumentBytes = vi.fn();
export const createDocumentRow = vi.fn();

// The real pure isNoiseSender (duplicated here so the mock needs no server-graph import):
// full lowercased address match, or a "@domain" entry match.
export function isNoiseSenderPure(from: string | null | undefined, list: string[]): boolean {
  if (typeof from !== "string" || from.trim() === "" || list.length === 0) return false;
  const addr = from.trim().toLowerCase();
  const at = addr.lastIndexOf("@");
  const domain = at >= 0 ? addr.slice(at) : "";
  for (const entry of list) {
    if (entry.startsWith("@")) {
      if (domain === entry) return true;
    } else if (addr === entry) return true;
  }
  return false;
}

// A fake tenant DB backing source-document reuse + needs-review cards.
export interface CardRow {
  orgId: string;
  agent: string;
  actionType: string;
  status: string;
  entityId: string;
  entityType: string;
  payload: string;
  reasoning: string;
}
/** A persisted Document row (provenance archive) — sha256-keyed for the dedupe read. */
export interface DocRow {
  id: string;
  orgId: string;
  sha256: string;
}

/** Mutable fixture state, shared across all split files via property mutation (never rebind
 *  the `state` identifier itself — only assign its properties, which is legal across a module
 *  boundary). */
export const state: {
  cards: CardRow[];
  documents: DocRow[];
  noiseSenders: string[];
} = { cards: [], documents: [], noiseSenders: [] };

const fakeTx = {
  // Document store backing archiveEmailOnce's (orgId, sha256) idempotency read. The row
  // itself is created via the MOCKED createDocumentRow helper (returns { id: "doc1" }); this
  // findFirst is the only Document DB access archiveEmailOnce makes through the tx.
  document: {
    findFirst: async ({ where }: { where: { orgId: string; sha256: string } }) => {
      const row = state.documents.find((d) => d.orgId === where.orgId && d.sha256 === where.sha256);
      return row ? { id: row.id } : null;
    },
  },
  inboxItem: {
    findFirst: async ({ where }: { where: Record<string, unknown> }) => {
      // The producer's pre-read is by `(sourceAgent, dedupeKey)` under a
      // `state: { not: "Resolved" }` predicate. The stored row keeps its stable
      // email key in `entityId`, so it is compared through the SAME formula the
      // producer used to build the key — never a second local convention (C-17).
      const dedupeKey = where.dedupeKey as string | undefined;
      const stateNot = (where.state as { not?: string } | undefined)?.not;
      const stateEq = typeof where.state === "string" ? where.state : undefined;
      const found = state.cards.find(
        (c) =>
          c.orgId === where.orgId &&
          c.agent === where.sourceAgent &&
          (dedupeKey === undefined ||
            inboxDedupeKey.reconNeedsReview(c.entityId) === dedupeKey) &&
          (stateNot === undefined || c.status !== stateNot) &&
          (stateEq === undefined || c.status === stateEq)
      );
      return found ? { id: "existing", reopenedCount: 0 } : null;
    },
    create: async ({ data }: { data: Record<string, unknown> }) => {
      // Enforce the spine's OPEN partial unique `InboxItem_open_dedupe_unique`
      // — (orgId, sourceAgent, dedupeKey) WHERE state <> 'Resolved' — so the
      // redelivery/concurrency tests still exercise the P2002 → savepoint path
      // that stops a duplicate card from wedging the Gmail API delivery.
      const row: CardRow = {
        orgId: data.orgId as string,
        agent: data.sourceAgent as string,
        actionType: data.kind as string,
        // The split test files assert on "Proposed" as "this card is open"; on
        // the spine that is `state: "Open"`, and the harness keeps the legacy
        // WORD so those assertions still read as the fact they always meant.
        status: "Proposed",
        entityId: data.sourceId as string,
        entityType: data.entityType as string,
        payload: JSON.stringify(data.proposedArgs ?? {}),
        reasoning: data.reasonCode as string,
      };
      const collides = state.cards.some(
        (c) =>
          c.orgId === row.orgId &&
          c.agent === row.agent &&
          inboxDedupeKey.reconNeedsReview(c.entityId) ===
            inboxDedupeKey.reconNeedsReview(row.entityId) &&
          c.status !== "Resolved"
      );
      if (collides) {
        const err = new Error("duplicate key value violates unique constraint") as Error & {
          code: string;
        };
        err.code = "P2002";
        throw err;
      }
      state.cards.push(row);
      return { id: `card${state.cards.length}` };
    },
    updateMany: async () => ({ count: 1 }),
  },
  // SAVEPOINT / ROLLBACK TO SAVEPOINT are no-ops in the fake tx (a single logical scope).
  $executeRaw: async () => 0,
  $executeRawUnsafe: async () => 0,
};
export { fakeTx };

// ── Helpers ───────────────────────────────────────────────────────────────────────────
/** Build a minimal RFC822 message buffer mailparser can parse. Extra headers (e.g.
 *  List-Unsubscribe, Precedence) can be injected for the bulk-mail kill-switch tests. */
export function rfc822(opts: {
  from: string;
  subject: string;
  text?: string;
  html?: string;
  authResults?: string;
  headers?: Record<string, string>;
}): Buffer {
  const lines = [
    `From: ${opts.from}`,
    `Subject: ${opts.subject}`,
    `Date: ${new Date().toUTCString()}`,
    `MIME-Version: 1.0`,
  ];
  if (opts.authResults) lines.push(`Authentication-Results: ${opts.authResults}`);
  for (const [k, v] of Object.entries(opts.headers ?? {})) lines.push(`${k}: ${v}`);
  if (opts.html && !opts.text) {
    lines.push(`Content-Type: text/html; charset=utf-8`, ``, opts.html);
  } else {
    lines.push(`Content-Type: text/plain; charset=utf-8`, ``, opts.text ?? "");
  }
  return Buffer.from(lines.join("\r\n"), "utf-8");
}

/** Build a multipart RFC822 with a text body + a single named attachment (base64). Used
 *  by the counterweight test (an ops-y subject carrying a real remittance attachment). */
export function rfc822WithAttachment(opts: {
  from: string;
  subject: string;
  body: string;
  attachment: { contentType: string; filename: string; content: string };
  /** Extra headers — the ESP-borne remittance tests need a List-Unsubscribe on an email
   *  that ALSO carries a voucher attachment. */
  headers?: Record<string, string>;
}): Buffer {
  const boundary = "ATTBOUND";
  return Buffer.from(
    [
      `From: ${opts.from}`,
      `Subject: ${opts.subject}`,
      `Date: ${new Date().toUTCString()}`,
      `MIME-Version: 1.0`,
      ...Object.entries(opts.headers ?? {}).map(([k, v]) => `${k}: ${v}`),
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      ``,
      `--${boundary}`,
      `Content-Type: text/plain; charset=utf-8`,
      ``,
      opts.body,
      `--${boundary}`,
      `Content-Type: ${opts.attachment.contentType}; name="${opts.attachment.filename}"`,
      `Content-Disposition: attachment; filename="${opts.attachment.filename}"`,
      `Content-Transfer-Encoding: base64`,
      ``,
      Buffer.from(opts.attachment.content, "utf-8").toString("base64"),
      `--${boundary}--`,
    ].join("\r\n"),
    "utf-8"
  );
}

export const ENV_KEYS = [
  "RECON_GMAIL_ALLOWLIST",
  "RECON_AGENT_ENABLED",
];

/** Reset every fixture + mock to its default shape. Call from each split file's `beforeEach`. */
export function resetHarnessState(): void {
  state.cards = [];
  state.documents = [];
  state.noiseSenders = [];
  intakeEvidence.mockReset();
  intakeDrafts.mockReset();
  agentIntakeEmail.mockReset();
  readAttachmentDocument.mockReset();
  readPdfText.mockReset();
  uploadDocumentBytes.mockReset();
  createDocumentRow.mockReset();
  // Default: intake finds one row, uploads succeed.
  intakeEvidence.mockResolvedValue({ parsed: 1, matched: 0, cards: 0, deduped: 0, usedLlmFallback: false, rows: [] });
  // Default: the one document reader is inert (null → no AI-read blob), while
  // intakeDrafts records nothing. Focused tests opt into a transcription.
  readAttachmentDocument.mockResolvedValue(null);
  intakeDrafts.mockResolvedValue({ parsed: 0, matched: 0, cards: 0, deduped: 0, rows: [] });
  agentIntakeEmail.mockResolvedValue({
    status: "processed",
    reviewRecommended: false,
    reason: "Not a payment",
  });
  // uploadDocumentBytes echoes the REAL sha256 of the bytes it receives (so archiveEmailOnce's
  // sha256-keyed dedupe read matches what createDocumentRow records — realistic, not a fixed
  // "abc" that would falsely collide two different emails).
  uploadDocumentBytes.mockImplementation(async (bytes: Buffer) => ({
    key: "documents/org1/2026/07/x.eml",
    sha256: sha256Hex(bytes),
    sizeBytes: (bytes as Buffer).length,
  }));
  // createDocumentRow records the archived Document into the store (keyed by the sha256 the
  // helper is handed) so a re-processed email's second archiveEmailOnce dedupes to it.
  let docSeq = 0;
  createDocumentRow.mockImplementation(async (_tx: unknown, input: { orgId: string; sha256: string }) => {
    const id = `doc${++docSeq}`;
    state.documents.push({ id, orgId: input.orgId, sha256: input.sha256 });
    return { id };
  });
}

/** Snapshot the relevant model/intake environment values and reset test defaults. */
export function setDefaultEnv(): Record<string, string | undefined> {
  const savedEnv: Record<string, string | undefined> = {};
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  delete process.env.RECON_GMAIL_ALLOWLIST;
  delete process.env.RECON_AGENT_ENABLED;
  return savedEnv;
}

/** Restore the ENV_KEYS values captured by setDefaultEnv. Call in afterEach. */
export function restoreEnv(savedEnv: Record<string, string | undefined>): void {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
}
