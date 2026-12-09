import "server-only";
import { randomUUID } from "node:crypto";
import type { GmailOutgoingAttachment } from "@/lib/gmail/mime";
import {
  GMAIL_INPUT_LIMITS,
  type GmailSendMode,
} from "@/lib/gmail/types";
import { gmailSendSchema } from "@/lib/gmail/validation";

export type ParsedGmailSendRequest =
  | {
      ok: true;
      data: {
        connectionId: string;
        requestId: string;
        mode: GmailSendMode;
        to: string[];
        cc: string[];
        subject: string;
        body: string;
        bodyHtml?: string;
        includeSignature: boolean;
        confirmed: boolean;
        threadId?: string;
        inReplyTo?: string;
        references?: string;
        attachments: GmailOutgoingAttachment[];
      };
    }
  | { ok: false; status: 400 | 413; error: string };

async function parseAttachments(
  form: FormData
): Promise<
  | { ok: true; attachments: GmailOutgoingAttachment[] }
  | { ok: false; status: 400 | 413; error: string }
> {
  const entries = [
    ...form.getAll("attachments"),
    ...form.getAll("file"),
  ];
  if (entries.some((entry) => typeof entry === "string")) {
    return { ok: false, status: 400, error: "Invalid attachment" };
  }
  const files = entries.filter((entry): entry is File => entry instanceof File);
  if (files.length > GMAIL_INPUT_LIMITS.attachmentsPerMessage) {
    return {
      ok: false,
      status: 413,
      error: `Attach at most ${GMAIL_INPUT_LIMITS.attachmentsPerMessage} files`,
    };
  }
  let totalBytes = 0;
  const attachments: GmailOutgoingAttachment[] = [];
  for (const file of files) {
    if (
      !file.name.trim() ||
      file.name.length > GMAIL_INPUT_LIMITS.attachmentName
    ) {
      return { ok: false, status: 400, error: "Invalid attachment name" };
    }
    if (file.size > GMAIL_INPUT_LIMITS.attachmentBytes) {
      return {
        ok: false,
        status: 413,
        error: `${file.name} exceeds the 2 MB attachment limit`,
      };
    }
    totalBytes += file.size;
    if (totalBytes > GMAIL_INPUT_LIMITS.attachmentTotalBytes) {
      return {
        ok: false,
        status: 413,
        error: "Attachments exceed the 3 MB message limit",
      };
    }
    attachments.push({
      filename: file.name,
      contentType: file.type || "application/octet-stream",
      bytes: new Uint8Array(await file.arrayBuffer()),
    });
  }
  return { ok: true, attachments };
}

export async function parseGmailSendRequest(
  request: Request
): Promise<ParsedGmailSendRequest> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  let input: unknown;
  let attachments: GmailOutgoingAttachment[] = [];

  if (contentType.startsWith("multipart/form-data")) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return { ok: false, status: 400, error: "Invalid email form" };
    }
    const payload = form.get("payload");
    if (typeof payload !== "string" || payload.length > 500_000) {
      return { ok: false, status: 400, error: "Invalid email payload" };
    }
    try {
      input = JSON.parse(payload);
    } catch {
      return { ok: false, status: 400, error: "Invalid email payload" };
    }
    const parsedAttachments = await parseAttachments(form);
    if (!parsedAttachments.ok) return parsedAttachments;
    attachments = parsedAttachments.attachments;
  } else if (contentType.includes("application/json")) {
    input = await request.json().catch(() => null);
  } else {
    return { ok: false, status: 400, error: "Unsupported email request" };
  }

  const parsed = gmailSendSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      error: parsed.error.issues[0]?.message ?? "Invalid email",
    };
  }
  const mode =
    parsed.data.mode ?? (parsed.data.threadId ? "Reply" : "New");
  return {
    ok: true,
    data: {
      ...parsed.data,
      requestId: parsed.data.requestId ?? randomUUID(),
      mode,
      attachments,
    },
  };
}
