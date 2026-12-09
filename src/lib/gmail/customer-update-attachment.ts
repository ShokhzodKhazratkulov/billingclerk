import "server-only";
import { createHash } from "node:crypto";
import type { GmailOutgoingAttachment } from "@/lib/gmail/mime";
import { GMAIL_INPUT_LIMITS } from "@/lib/gmail/types";
import {
  getDocumentStream,
  isOrgNamespacedKey,
} from "@/lib/storage";
import { withOrg } from "@/lib/with-org";

export interface CustomerUpdateAttachmentManifestItem {
  documentId: string;
  sha256: string;
}

export class CustomerUpdateAttachmentError extends Error {
  constructor(
    readonly code: string,
    readonly permanent: boolean
  ) {
    super(code);
    this.name = "CustomerUpdateAttachmentError";
  }
}

export const GMAIL_CUSTOMER_UPDATE_ATTACHMENT_TIMEOUT_MS = 3_000;

export function parseCustomerUpdateAttachmentManifest(
  value: unknown
): CustomerUpdateAttachmentManifestItem[] {
  if (!Array.isArray(value)) {
    throw new CustomerUpdateAttachmentError(
      "attachment_manifest_invalid",
      true
    );
  }
  if (value.length > GMAIL_INPUT_LIMITS.attachmentsPerMessage) {
    throw new CustomerUpdateAttachmentError(
      "attachment_manifest_too_large",
      true
    );
  }
  return value.map((item) => {
    if (
      !item ||
      typeof item !== "object" ||
      Array.isArray(item) ||
      typeof (item as { documentId?: unknown }).documentId !== "string" ||
      typeof (item as { sha256?: unknown }).sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test((item as { sha256: string }).sha256)
    ) {
      throw new CustomerUpdateAttachmentError(
        "attachment_manifest_invalid",
        true
      );
    }
    return {
      documentId: (item as { documentId: string }).documentId,
      sha256: (item as { sha256: string }).sha256,
    };
  });
}

async function readBounded(
  key: string,
  maximumBytes: number,
  signal: AbortSignal
): Promise<Buffer> {
  let stream: Awaited<ReturnType<typeof getDocumentStream>>;
  try {
    stream = await getDocumentStream(key, signal);
  } catch {
    throw new CustomerUpdateAttachmentError(
      signal.aborted
        ? "attachment_fetch_timeout"
        : "attachment_fetch_failed",
      false
    );
  }
  const abort = () =>
    stream.destroy(new Error("attachment_fetch_timeout"));
  signal.addEventListener("abort", abort, { once: true });
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    for await (const chunk of stream) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.byteLength;
      if (bytes > maximumBytes) {
        stream.destroy();
        throw new CustomerUpdateAttachmentError(
          "attachment_file_too_large",
          true
        );
      }
      chunks.push(buffer);
    }
  } catch (error) {
    if (signal.aborted) {
      throw new CustomerUpdateAttachmentError(
        "attachment_fetch_timeout",
        false
      );
    }
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
  }
  return Buffer.concat(chunks, bytes);
}

/**
 * Resolve only the exact rate-confirmation documents frozen at enqueue time.
 * RLS/pointer checks happen before any object-store read, and the byte/hash
 * checks ensure a retry cannot send a changed file under the old request ID.
 */
export async function loadCustomerUpdateAttachments(args: {
  orgId: string;
  loadId: string;
  manifest: unknown;
}): Promise<GmailOutgoingAttachment[]> {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    GMAIL_CUSTOMER_UPDATE_ATTACHMENT_TIMEOUT_MS
  );
  try {
    return await loadCustomerUpdateAttachmentsWithSignal(
      args,
      controller.signal
    );
  } finally {
    clearTimeout(timeout);
  }
}

async function loadCustomerUpdateAttachmentsWithSignal(
  args: {
    orgId: string;
    loadId: string;
    manifest: unknown;
  },
  signal: AbortSignal
): Promise<GmailOutgoingAttachment[]> {
  const manifest = parseCustomerUpdateAttachmentManifest(args.manifest);
  if (manifest.length === 0) return [];
  const ids = manifest.map((item) => item.documentId);
  const documents = await withOrg(args.orgId, (tx) =>
    tx.document.findMany({
      where: {
        orgId: args.orgId,
        loadId: args.loadId,
        id: { in: ids },
        kind: "ratecon",
      },
      select: {
        id: true,
        key: true,
        sha256: true,
        mime: true,
        filename: true,
        sizeBytes: true,
      },
    })
  );
  const byId = new Map(documents.map((document) => [document.id, document]));
  const attachments: GmailOutgoingAttachment[] = [];
  let totalBytes = 0;
  for (const item of manifest) {
    const document = byId.get(item.documentId);
    if (
      !document ||
      document.sha256 !== item.sha256 ||
      !isOrgNamespacedKey(document.key, args.orgId)
    ) {
      throw new CustomerUpdateAttachmentError(
        "attachment_missing_or_changed",
        true
      );
    }
    if (
      document.sizeBytes != null &&
      document.sizeBytes > GMAIL_INPUT_LIMITS.attachmentBytes
    ) {
      throw new CustomerUpdateAttachmentError(
        "attachment_file_too_large",
        true
      );
    }
    const bytes = await readBounded(
      document.key,
      GMAIL_INPUT_LIMITS.attachmentBytes,
      signal
    );
    totalBytes += bytes.byteLength;
    if (totalBytes > GMAIL_INPUT_LIMITS.attachmentTotalBytes) {
      throw new CustomerUpdateAttachmentError(
        "attachment_total_too_large",
        true
      );
    }
    const actualHash = createHash("sha256").update(bytes).digest("hex");
    if (actualHash !== item.sha256) {
      throw new CustomerUpdateAttachmentError(
        "attachment_hash_mismatch",
        true
      );
    }
    attachments.push({
      filename:
        document.filename?.trim() ||
        `rate-confirmation-${document.id}.pdf`,
      contentType: document.mime || "application/octet-stream",
      bytes,
    });
  }
  return attachments;
}
