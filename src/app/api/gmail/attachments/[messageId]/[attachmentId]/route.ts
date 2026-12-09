import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { requireGmailConnectionAccess } from "@/lib/gmail/access";
import {
  getGmailAttachment,
  GmailAttachmentDownloadError,
} from "@/lib/gmail/attachments";
import {
  gmailConnectionIdSchema,
  gmailResourceIdSchema,
} from "@/lib/gmail/validation";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

function contentDisposition(filename: string): string {
  const ascii =
    filename
      .normalize("NFKD")
      .replace(/[^\x20-\x7E]/g, "_")
      .replace(/["\\]/g, "_")
      .slice(0, 180) || "attachment";
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (character) =>
      `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export async function GET(
  request: NextRequest,
  {
    params,
  }: {
    params: Promise<{ messageId: string; attachmentId: string }>;
  }
): Promise<Response> {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;

  const routeParams = await params;
  const connectionId = gmailConnectionIdSchema.safeParse(
    request.nextUrl.searchParams.get("connectionId")
  );
  const messageId = gmailResourceIdSchema.safeParse(routeParams.messageId);
  const attachmentId = gmailResourceIdSchema.safeParse(
    routeParams.attachmentId
  );
  if (!connectionId.success || !messageId.success || !attachmentId.success) {
    return NextResponse.json(
      { error: "Invalid Gmail attachment" },
      { status: 400 }
    );
  }
  const access = await requireGmailConnectionAccess(
    org,
    connectionId.data,
    "view"
  );
  if (!access.ok) {
    return NextResponse.json(
      { error: access.code === "not_found" ? "Gmail account not found" : "Forbidden" },
      { status: access.status }
    );
  }

  try {
    const attachment = await getGmailAttachment({
      orgId: org.orgId,
      connectionId: connectionId.data,
      messageId: messageId.data,
      attachmentId: attachmentId.data,
    });
    const body = new ArrayBuffer(attachment.bytes.byteLength);
    new Uint8Array(body).set(attachment.bytes);
    return new Response(body, {
      status: 200,
      headers: {
        "Cache-Control": "private, no-store, max-age=0",
        "Content-Disposition": contentDisposition(attachment.filename),
        "Content-Length": String(attachment.bytes.byteLength),
        "Content-Type": attachment.contentType,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof GmailAttachmentDownloadError) {
      const status =
        error.code === "not_found"
          ? 404
          : error.code === "too_large"
            ? 413
            : 502;
      return NextResponse.json(
        {
          error:
            status === 413
              ? "This Gmail attachment is too large to download here"
              : status === 404
                ? "Gmail attachment not found"
                : "Gmail returned an invalid attachment",
        },
        { status }
      );
    }
    captureError(error, {
      scope: "api.gmail.attachments.GET",
      extra: {
        orgId: org.orgId,
        connectionId: connectionId.data,
        gmailMessageId: messageId.data,
      },
    });
    return NextResponse.json(
      { error: "Failed to download Gmail attachment" },
      { status: 502 }
    );
  }
}
