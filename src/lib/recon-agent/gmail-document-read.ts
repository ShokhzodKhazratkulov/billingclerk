/**
 * Bounded Gmail attachment transcription. This module owns the provider-time,
 * per-message, per-delivery, and byte gates so Gmail intake remains orchestration rather
 * than a second document-reader implementation.
 */
import "server-only";

import type { OpenRouterProvenance } from "@/lib/ai/openrouter";
import {
  MAX_RECON_ATTACHMENT_BYTES,
  RECON_DOCUMENT_ATTACHMENTS_PER_MESSAGE,
  RECON_DOCUMENT_BATCH_RESERVATION_MS,
  reserveReconAiTime,
  type ReconAiTimeBudget,
} from "@/lib/recon-agent/document-media";
import { readAttachmentDocument } from "@/lib/recon-agent/ocr-extract";

export interface GmailDocumentCandidate {
  bytes: Buffer;
  mime: string;
  filename: string;
}

export interface GmailDocumentBlob {
  text: string;
  origin: "attachment";
  documentRead: OpenRouterProvenance;
  documentReadIncomplete: boolean;
}

export async function readGmailDocumentCandidates(args: {
  candidates: readonly GmailDocumentCandidate[];
  documentReadBudget: { remaining: number };
  aiTimeBudget: ReconAiTimeBudget;
}): Promise<{ blobs: GmailDocumentBlob[]; unreadDocumentCount: number }> {
  const candidatesToRead: GmailDocumentCandidate[] = [];
  let unreadDocumentCount = 0;
  let documentBatchReserved = false;

  for (const candidate of args.candidates) {
    if (args.documentReadBudget.remaining <= 0) {
      console.warn(
        `[gmail-intake] document-cap-reached attachment=${JSON.stringify(candidate.filename)} — source queued for review`
      );
      unreadDocumentCount += 1;
      continue;
    }
    if (candidatesToRead.length >= RECON_DOCUMENT_ATTACHMENTS_PER_MESSAGE) {
      console.warn(
        `[gmail-intake] message-document-cap-reached attachment=${JSON.stringify(candidate.filename)} — source queued for review`
      );
      unreadDocumentCount += 1;
      continue;
    }
    if (candidate.bytes.length > MAX_RECON_ATTACHMENT_BYTES) {
      console.warn(
        `[gmail-intake] document-oversize attachment=${JSON.stringify(candidate.filename)} bytes=${candidate.bytes.length}`
      );
      unreadDocumentCount += 1;
      continue;
    }
    if (!documentBatchReserved) {
      if (!reserveReconAiTime(args.aiTimeBudget, RECON_DOCUMENT_BATCH_RESERVATION_MS)) {
        console.warn(
          `[gmail-intake] ai-time-cap-reached attachment=${JSON.stringify(candidate.filename)} — source queued for review`
        );
        unreadDocumentCount += 1;
        continue;
      }
      documentBatchReserved = true;
    }
    args.documentReadBudget.remaining -= 1;
    candidatesToRead.push(candidate);
  }

  // Promise.all preserves source order while bounding N attachments to one
  // provider deadline instead of serially spending N deadlines.
  const reads = await Promise.all(candidatesToRead.map(async (candidate) => ({
    candidate,
    read: await readAttachmentDocument(candidate.bytes, candidate.mime),
  })));
  const blobs: GmailDocumentBlob[] = [];
  for (const { candidate, read } of reads) {
    const text = read?.text.trim();
    if (!read || !text) {
      unreadDocumentCount += 1;
      continue;
    }
    console.warn(
      `[gmail-intake] document-read attachment=${JSON.stringify(candidate.filename)} mime=${candidate.mime} chars=${read.text.length}`
    );
    blobs.push({
      text,
      origin: "attachment",
      documentRead: read.provenance,
      documentReadIncomplete: read.incomplete === true,
    });
  }
  return { blobs, unreadDocumentCount };
}
