import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { requireGmailConnectionAccess } from "@/lib/gmail/access";
import {
  analyzeGmailThread,
  assistGmailThread,
  auditGmailAttachment,
  dialogueAboutGmailThread,
  draftGmailCustomerUpdate,
  GmailAiError,
  polishGmailDraft,
} from "@/lib/gmail/ai";
import type { GmailAiActionResult } from "@/lib/gmail/types";
import { gmailAiSchema } from "@/lib/gmail/validation";
import { captureError } from "@/lib/observe";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;

  const parsed = gmailAiSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid AI request" },
      { status: 400 }
    );
  }

  const capability = parsed.data.action === "polish" ? "send" : "view";
  const access = await requireGmailConnectionAccess(
    org,
    parsed.data.connectionId,
    capability
  );
  if (!access.ok) {
    return NextResponse.json(
      { error: access.code === "not_found" ? "Gmail account not found" : "Forbidden" },
      { status: access.status }
    );
  }

  const limited = await checkRateLimit("gmailAi", org.orgId);
  if (!limited.ok) return rateLimitedResponse(limited);

  try {
    let response: GmailAiActionResult;
    switch (parsed.data.action) {
      case "thread-assist":
        response = {
          action: parsed.data.action,
          result: await assistGmailThread({
            orgId: org.orgId,
            connectionId: parsed.data.connectionId,
            threadId: parsed.data.threadId,
          }),
        };
        break;
      case "analyze":
        response = {
          action: parsed.data.action,
          result: await analyzeGmailThread({
            orgId: org.orgId,
            connectionId: parsed.data.connectionId,
            threadId: parsed.data.threadId,
          }),
        };
        break;
      case "dialogue":
        response = {
          action: parsed.data.action,
          result: await dialogueAboutGmailThread({
            orgId: org.orgId,
            connectionId: parsed.data.connectionId,
            threadId: parsed.data.threadId,
            prompt: parsed.data.prompt,
          }),
        };
        break;
      case "customer-update":
        response = {
          action: parsed.data.action,
          result: await draftGmailCustomerUpdate({
            orgId: org.orgId,
            connectionId: parsed.data.connectionId,
            threadId: parsed.data.threadId,
          }),
        };
        break;
      case "document-audit":
        response = {
          action: parsed.data.action,
          result: await auditGmailAttachment({
            orgId: org.orgId,
            connectionId: parsed.data.connectionId,
            messageId: parsed.data.messageId,
            attachmentId: parsed.data.attachmentId,
          }),
        };
        break;
      case "polish":
        response = {
          action: parsed.data.action,
          result: await polishGmailDraft({
            subject: parsed.data.subject,
            body: parsed.data.body,
            tone: parsed.data.tone,
          }),
        };
        break;
    }
    return NextResponse.json(response);
  } catch (error) {
    captureError(error, {
      scope: "api.gmail.ai.POST",
      extra: {
        orgId: org.orgId,
        connectionId: parsed.data.connectionId,
        action: parsed.data.action,
      },
    });
    if (error instanceof GmailAiError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.code === "unsupported" ? 400 : 503 }
      );
    }
    return NextResponse.json(
      { error: "Email AI could not complete this request" },
      { status: 502 }
    );
  }
}
