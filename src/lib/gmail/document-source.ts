/**
 * Trusted Gmail -> archived Document provenance.
 *
 * The provider ids in GmailDocumentSource are never extractor/model output.
 * Live intake earns them from the exact Gmail API raw response. Legacy repair
 * earns them only when a Gmail candidate's complete raw bytes have the same
 * SHA-256 as the archived Document. RFC Message-ID is only a bounded search
 * hint; it is attacker-controlled and is never sufficient proof by itself.
 */
import "server-only";

import { Buffer } from "node:buffer";
import type { Readable } from "node:stream";
import { withOrg } from "@/lib/with-org";
import { gmailFetch } from "@/lib/gmail/client";
import {
  decodeGmailRawMessage,
  type GmailRawMessage,
} from "@/lib/gmail/recon-bridge-contract";
import { getDocumentStream, isOrgNamespacedKey } from "@/lib/storage";
import { sha256Hex } from "@/lib/content-hash";
import { captureError } from "@/lib/observe";
import type { ConnectedGmailSource } from "@/lib/recon-agent/gmail-message-intake";

const MAX_ARCHIVED_EMAIL_BYTES = 30 * 1024 * 1024;
const MAX_HEADER_BYTES = 256 * 1024;
const SEARCH_PAGE_SIZE = 10;
const MAX_SEARCH_CANDIDATES = 50;
export const GMAIL_DOCUMENT_BACKFILL_BATCH_SIZE = 15;

export type GmailDocumentVerificationMethod =
  | "gmail-api-intake"
  | "gmail-api-raw-sha256";

export class GmailDocumentSourceConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GmailDocumentSourceConflictError";
  }
}

export interface RecordGmailDocumentSourceInput {
  orgId: string;
  documentId: string;
  gmailSource: ConnectedGmailSource;
  gmailRawSha256: string;
  verificationMethod: GmailDocumentVerificationMethod;
  verifiedAt: Date;
}

function assertProviderId(value: string, label: string): void {
  if (value.length < 1 || value.length > 200) {
    throw new Error(`${label} must contain 1-200 characters`);
  }
}

function sameSource(
  row: {
    gmailConnectionId: string;
    gmailMessageId: string;
    gmailThreadId: string;
    documentSha256: string;
    gmailRawSha256: string;
  },
  input: RecordGmailDocumentSourceInput,
  documentSha256: string
): boolean {
  return (
    row.gmailConnectionId === input.gmailSource.connectionId &&
    row.gmailMessageId === input.gmailSource.messageId &&
    row.gmailThreadId === input.gmailSource.threadId &&
    row.documentSha256 === documentSha256 &&
    row.gmailRawSha256 === input.gmailRawSha256
  );
}

/**
 * Atomic first-writer-wins provenance stamp. createMany(skipDuplicates) emits
 * INSERT ... ON CONFLICT DO NOTHING, so a live-intake/backfill race never aborts
 * the transaction and never overwrites the winner. A losing writer must read
 * back the exact same proof; any disagreement is an integrity conflict.
 */
export async function recordGmailDocumentSource(
  input: RecordGmailDocumentSourceInput
): Promise<"created" | "already-recorded"> {
  assertProviderId(input.gmailSource.connectionId, "Gmail connection id");
  assertProviderId(input.gmailSource.messageId, "Gmail message id");
  assertProviderId(input.gmailSource.threadId, "Gmail thread id");
  if (!/^[0-9a-f]{64}$/.test(input.gmailRawSha256)) {
    throw new Error("Gmail raw SHA-256 is invalid");
  }

  return withOrg(input.orgId, async (tx) => {
    const document = await tx.document.findFirst({
      where: {
        id: input.documentId,
        orgId: input.orgId,
        source: "email",
        mime: "message/rfc822",
      },
      select: { sha256: true },
    });
    if (!document) throw new Error("Archived Gmail document was not found");

    // Trust boundary: full-byte equality is required BEFORE the write. A
    // matching RFC Message-ID alone is never evidence of document identity.
    if (document.sha256 !== input.gmailRawSha256) {
      throw new Error("Gmail raw bytes do not match the archived document");
    }

    const inserted = await tx.gmailDocumentSource.createMany({
      data: [
        {
          orgId: input.orgId,
          documentId: input.documentId,
          gmailConnectionId: input.gmailSource.connectionId,
          gmailMessageId: input.gmailSource.messageId,
          gmailThreadId: input.gmailSource.threadId,
          verificationMethod: input.verificationMethod,
          documentSha256: document.sha256,
          gmailRawSha256: input.gmailRawSha256,
          verifiedAt: input.verifiedAt,
        },
      ],
      skipDuplicates: true,
    });
    const persisted = await tx.gmailDocumentSource.findFirst({
      where: { orgId: input.orgId, documentId: input.documentId },
      select: {
        gmailConnectionId: true,
        gmailMessageId: true,
        gmailThreadId: true,
        documentSha256: true,
        gmailRawSha256: true,
      },
    });
    if (!persisted || !sameSource(persisted, input, document.sha256)) {
      throw new GmailDocumentSourceConflictError(
        "Archived document already has different Gmail provenance"
      );
    }
    return inserted.count === 1 ? "created" : "already-recorded";
  });
}

/** Stamp one raw response received from the official connected Gmail API. */
export async function recordConnectedGmailDocument(args: {
  orgId: string;
  documentId: string | null;
  gmailSource: ConnectedGmailSource | undefined;
  raw: Buffer;
  verifiedAt: Date;
}): Promise<void> {
  if (!args.documentId || !args.gmailSource) return;
  await recordGmailDocumentSource({
    orgId: args.orgId,
    documentId: args.documentId,
    gmailSource: args.gmailSource,
    gmailRawSha256: sha256Hex(args.raw),
    verificationMethod: "gmail-api-intake",
    verifiedAt: args.verifiedAt,
  });
}

async function readBoundedStream(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stream) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += bytes.length;
      if (total > MAX_ARCHIVED_EMAIL_BYTES) {
        throw new Error("Archived email exceeds the provenance repair limit");
      }
      chunks.push(bytes);
    }
    return Buffer.concat(chunks, total);
  } finally {
    stream.destroy();
  }
}

/** Conservative RFC Message-ID parser for a bounded raw header block. */
export function rfcMessageIdSearchToken(raw: Buffer): string | null {
  const prefix = raw.subarray(0, Math.min(raw.length, MAX_HEADER_BYTES)).toString("latin1");
  const boundary = prefix.search(/\r?\n\r?\n/);
  if (boundary < 0) return null;
  const unfolded = prefix
    .slice(0, boundary)
    .replace(/\r?\n[\t ]+/g, " ");
  const match = unfolded.match(/^Message-ID:[\t ]*(.+)$/im);
  if (!match) return null;
  const value = match[1].trim();
  const token = value.startsWith("<") && value.endsWith(">")
    ? value.slice(1, -1)
    : value;
  // Deliberately conservative. An exotic but valid id can remain unlinked;
  // widening this into a Gmail-search injection or quota amplifier cannot.
  return token.length <= 998 && /^[^\s<>"\\]+@[^\s<>"\\]+$/.test(token)
    ? token
    : null;
}

interface GmailMessageList {
  messages?: Array<{ id?: unknown; threadId?: unknown }>;
  nextPageToken?: unknown;
}

interface BackfillDocument {
  id: string;
  key: string;
  sha256: string;
  sizeBytes: number | null;
}

async function exactGmailSourceForDocument(args: {
  orgId: string;
  connectionId: string;
  document: BackfillDocument;
}): Promise<{ source: ConnectedGmailSource; rawSha256: string } | null> {
  if (!isOrgNamespacedKey(args.document.key, args.orgId)) {
    throw new Error("Archived email key is outside the organization namespace");
  }
  if (
    args.document.sizeBytes !== null &&
    args.document.sizeBytes > MAX_ARCHIVED_EMAIL_BYTES
  ) {
    throw new Error("Archived email exceeds the provenance repair limit");
  }
  const stream = await getDocumentStream(
    args.document.key,
    AbortSignal.timeout(30_000)
  );
  const archived = await readBoundedStream(stream);
  if (sha256Hex(archived) !== args.document.sha256) {
    throw new Error("Archived email bytes no longer match Document.sha256");
  }
  const messageId = rfcMessageIdSearchToken(archived);
  if (!messageId) return null;

  let pageToken: string | null = null;
  let candidatesSeen = 0;
  const exact = new Map<string, { source: ConnectedGmailSource; rawSha256: string }>();
  do {
    const params = new URLSearchParams({
      q: `rfc822msgid:${messageId}`,
      includeSpamTrash: "true",
      maxResults: String(SEARCH_PAGE_SIZE),
    });
    if (pageToken) params.set("pageToken", pageToken);
    const page = await gmailFetch<GmailMessageList>(
      args.orgId,
      args.connectionId,
      `/messages?${params.toString()}`
    );
    const refs = Array.isArray(page.messages) ? page.messages : [];
    for (const ref of refs) {
      if (
        typeof ref.id !== "string" ||
        ref.id.length === 0 ||
        typeof ref.threadId !== "string" ||
        ref.threadId.length === 0
      ) {
        continue;
      }
      candidatesSeen += 1;
      if (candidatesSeen > MAX_SEARCH_CANDIDATES) {
        throw new Error("Gmail Message-ID search exceeded the bounded candidate limit");
      }
      const response = await gmailFetch<GmailRawMessage>(
        args.orgId,
        args.connectionId,
        `/messages/${encodeURIComponent(ref.id)}?format=raw&fields=id%2CthreadId%2Craw`
      );
      const raw = decodeGmailRawMessage(response, {
        id: ref.id,
        threadId: ref.threadId,
      });
      const rawSha256 = sha256Hex(raw);
      if (rawSha256 !== args.document.sha256) continue;
      exact.set(ref.id, {
        source: {
          connectionId: args.connectionId,
          messageId: ref.id,
          threadId: ref.threadId,
        },
        rawSha256,
      });
    }
    pageToken = typeof page.nextPageToken === "string" && page.nextPageToken
      ? page.nextPageToken
      : null;
  } while (pageToken && candidatesSeen < MAX_SEARCH_CANDIDATES);

  // Never accept a match from a partial result set. A still-present page token
  // means Gmail found more candidates than this maintenance path is allowed to
  // fetch, so uniqueness has not been proven.
  if (pageToken) {
    throw new Error("Gmail Message-ID search exceeded the bounded candidate limit");
  }

  if (exact.size > 1) {
    throw new Error("More than one Gmail message matched the archived raw bytes");
  }
  return exact.values().next().value ?? null;
}

export interface GmailDocumentBackfillResult {
  scanned: number;
  linked: number;
  notFound: number;
  failed: number;
  hasMore: boolean;
  nextCursor: string | null;
  remainingUnlinked: number;
}

/**
 * Repair one bounded page. Network work happens outside every transaction; each
 * successful proof is persisted by recordGmailDocumentSource's short atomic
 * transaction. Cursor validation is tenant-scoped before it can affect paging.
 */
export async function backfillGmailDocumentSources(args: {
  orgId: string;
  connectionId: string;
  cursor?: string | null;
  now: Date;
}): Promise<GmailDocumentBackfillResult> {
  const candidates = await withOrg(args.orgId, async (tx) => {
    const cursorRow = args.cursor
      ? await tx.document.findFirst({
          where: { orgId: args.orgId, id: args.cursor },
          select: { id: true, createdAt: true },
        })
      : null;
    if (args.cursor && !cursorRow) throw new Error("Invalid Gmail provenance cursor");
    return tx.document.findMany({
      where: {
        orgId: args.orgId,
        source: "email",
        mime: "message/rfc822",
        gmailSource: null,
        ...(cursorRow
          ? {
              OR: [
                { createdAt: { gt: cursorRow.createdAt } },
                { createdAt: cursorRow.createdAt, id: { gt: cursorRow.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: GMAIL_DOCUMENT_BACKFILL_BATCH_SIZE + 1,
      select: { id: true, key: true, sha256: true, sizeBytes: true },
    });
  });
  const hasMore = candidates.length > GMAIL_DOCUMENT_BACKFILL_BATCH_SIZE;
  const batch = candidates.slice(0, GMAIL_DOCUMENT_BACKFILL_BATCH_SIZE);

  let linked = 0;
  let notFound = 0;
  let failed = 0;
  for (const document of batch) {
    try {
      const match = await exactGmailSourceForDocument({
        orgId: args.orgId,
        connectionId: args.connectionId,
        document,
      });
      if (!match) {
        notFound += 1;
        continue;
      }
      await recordGmailDocumentSource({
        orgId: args.orgId,
        documentId: document.id,
        gmailSource: match.source,
        gmailRawSha256: match.rawSha256,
        verificationMethod: "gmail-api-raw-sha256",
        verifiedAt: args.now,
      });
      linked += 1;
    } catch (error) {
      failed += 1;
      captureError(error, {
        scope: "gmail.document-source.backfill",
        extra: { orgId: args.orgId, documentId: document.id },
      });
    }
  }

  const remainingUnlinked = await withOrg(args.orgId, (tx) =>
    tx.document.count({
      where: {
        orgId: args.orgId,
        source: "email",
        mime: "message/rfc822",
        gmailSource: null,
      },
    })
  );
  const last = batch.at(-1) ?? null;
  return {
    scanned: batch.length,
    linked,
    notFound,
    failed,
    hasMore,
    nextCursor: hasMore && last ? last.id : null,
    remainingUnlinked,
  };
}
