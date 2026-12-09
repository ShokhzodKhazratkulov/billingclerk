import { NextRequest, NextResponse } from "next/server";
import { logAction } from "@/lib/audit";
import { clientIp } from "@/lib/client-ip";
import { requireGmailConnectionAccess } from "@/lib/gmail/access";
import { gmailSendRequiresConfirmation } from "@/lib/gmail/compose-preferences-shared";
import {
  claimGmailSend,
  finishGmailSendAttempt,
  hashGmailSendPayload,
} from "@/lib/gmail/send-attempt";
import {
  isAmbiguousGmailSendFailure,
  sendGmailMessage,
} from "@/lib/gmail/send-message";
import { parseGmailSendRequest } from "@/lib/gmail/send-request";
import { captureError } from "@/lib/observe";
import {
  checkRateLimit,
  rateLimitedResponse,
} from "@/lib/rate-limit";
import { requireOrgSession } from "@/lib/require-auth";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function finishAttemptSafely(
  args: Parameters<typeof finishGmailSendAttempt>[0]
) {
  try {
    return await finishGmailSendAttempt(args);
  } catch (error) {
    captureError(error, {
      scope: "api.gmail.send.attempt",
      extra: {
        orgId: args.orgId,
        attemptId: args.attemptId,
        status: args.status,
      },
    });
    return false;
  }
}

export async function POST(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;

  const parsed = await parseGmailSendRequest(request);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error },
      { status: parsed.status }
    );
  }
  const input = parsed.data;
  const access = await requireGmailConnectionAccess(
    org,
    input.connectionId,
    "send"
  );
  if (!access.ok) {
    return NextResponse.json(
      {
        error:
          access.code === "not_found"
            ? "Gmail account not found"
            : "Forbidden",
      },
      { status: access.status }
    );
  }
  if (
    gmailSendRequiresConfirmation(
      access.connection.sendConfirmationMode,
      input.mode,
      Boolean(input.threadId)
    ) &&
    !input.confirmed
  ) {
    return NextResponse.json(
      {
        error: "Confirm this message before sending.",
        code: "confirmation_required",
      },
      { status: 409 }
    );
  }

  const limited = await checkRateLimit("gmailSend", org.orgId);
  if (!limited.ok) return rateLimitedResponse(limited);

  const payloadHash = hashGmailSendPayload(input);
  const claim = await claimGmailSend({
    orgId: org.orgId,
    userId: org.userId,
    connectionId: input.connectionId,
    requestId: input.requestId,
    payloadHash,
    mode: input.mode,
  });
  if (claim.kind === "conflict") {
    return NextResponse.json(
      { error: "This send request ID was already used for different content" },
      { status: 409 }
    );
  }
  if (claim.kind === "sent") {
    return NextResponse.json({
      status: "sent",
      id: claim.gmailMessageId,
      threadId: claim.gmailThreadId,
      replayed: true,
    });
  }
  if (claim.kind === "unknown") {
    return NextResponse.json({ status: "unknown" }, { status: 202 });
  }

  let sent: Awaited<ReturnType<typeof sendGmailMessage>>;
  try {
    sent = await sendGmailMessage({
      orgId: org.orgId,
      connectionId: input.connectionId,
      to: input.to,
      cc: input.cc,
      subject: input.subject,
      body: input.body,
      bodyHtml: input.bodyHtml,
      includeSignature: input.includeSignature,
      attachments: input.attachments,
      threadId: input.threadId,
      inReplyTo: input.inReplyTo,
      references: input.references,
    });
  } catch (error) {
    const unknown = isAmbiguousGmailSendFailure(error);
    await finishAttemptSafely({
      orgId: org.orgId,
      attemptId: claim.attemptId,
      status: unknown ? "Unknown" : "Failed",
    });
    captureError(error, {
      scope: "api.gmail.send.POST",
      extra: {
        orgId: org.orgId,
        connectionId: input.connectionId,
        requestId: input.requestId,
      },
    });
    if (unknown) {
      return NextResponse.json({ status: "unknown" }, { status: 202 });
    }
    return NextResponse.json(
      { error: "Gmail could not send this message" },
      { status: 502 }
    );
  }

  // Gmail is authoritative once it accepts the message. If the follow-up
  // ledger/audit sinks fail, return the real send result and keep the claimed
  // Processing row as a no-resend barrier for the same requestId.
  await finishAttemptSafely({
    orgId: org.orgId,
    attemptId: claim.attemptId,
    status: "Sent",
    gmailMessageId: sent.id,
    gmailThreadId: sent.threadId,
  });

  try {
    await withOrg(org.orgId, (tx) =>
      logAction(
        org,
        {
          action: input.threadId ? "gmail.reply" : "gmail.send",
          entityType: "GmailThread",
          entityId: sent.threadId,
          route: "POST /api/gmail/send",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
          changes: {
            after: {
              connectionId: input.connectionId,
              recipientCount: input.to.length + input.cc.length,
              attachmentCount: input.attachments.length,
              mode: input.mode,
            },
          },
        },
        tx
      )
    );
  } catch (error) {
    captureError(error, {
      scope: "api.gmail.send.audit",
      extra: { orgId: org.orgId, connectionId: input.connectionId },
    });
  }
  return NextResponse.json({
    status: "sent",
    id: sent.id,
    threadId: sent.threadId,
  });
}
