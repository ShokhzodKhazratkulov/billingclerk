/**
 * Statement document view model (Phase S stage 2).
 *
 *  GET /api/settlements/statement?id=<settlementId>
 *    → buildStatementViewModel output for ONE settlement: the header (driver +
 *      company + YTD), meta (statement #, payroll id, work period, miles), money
 *      summary, trip rows, deduction rows (plan installments carry total +
 *      remaining), and recurring rows.
 *
 * VIEW-only: any authenticated org member may read a statement (requireOrgSession);
 * the mutating surfaces (POST/PATCH/PUT /api/settlements) stay role-gated.
 *
 * Thin route (Phase 1a delivery gap): the org-scoped read + buildStatementViewModel
 * assembly now live in statement-read.ts, shared with the auto-email path so the
 * on-screen statement and the emailed PDF can never disagree. This route maps that
 * shared result to HTTP; it re-derives NO money and NO dates.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { captureError } from "@/lib/observe";
import {
  isStatementDeliverable,
  readStatementForSettlement,
} from "@/lib/statement-read";
import { renderStatementPdf } from "@/lib/pdf/statement-pdf";
import { sendStatementEmailWithOutcome } from "@/lib/statement-email";
import { emailDeliveryReadiness } from "@/lib/email";
import {
  claimStatementResend,
  recordStatementDeliveryFailure,
  recordStatementDeliverySuccess,
} from "@/lib/statement-resend";
import { findDriverTelegramId, sendStatementTelegram } from "@/lib/statement-telegram";
import { parseOr400, statementActionSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const download = request.nextUrl.searchParams.get("download") === "1";
  // Viewing remains open to every org member. Sending/downloading mirrors the
  // original finalize-send role gate: admin/accountant, with owner bypass.
  const org = download
    ? await requireRole(["admin", "accountant"])
    : await requireRole(["admin", "dispatcher", "accountant"]);
  if (org instanceof NextResponse) return org;

  const id = request.nextUrl.searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }

  try {
    const read = await readStatementForSettlement(org.orgId, id);
    if (read.status === "not_found") {
      return NextResponse.json({ error: "Settlement not found" }, { status: 404 });
    }
    if (download) {
      if (!isStatementDeliverable(read.settlementStatus)) {
        return NextResponse.json(
          { error: "Only Finalized or Paid statements can be downloaded." },
          { status: 409 }
        );
      }
      const pdf = await renderStatementPdf(read.vm);
      // Defense-in-depth: sanitize BOTH the numbered and id fallback forms before
      // interpolation into Content-Disposition (never trust a header value).
      const rawRef = String(read.vm.meta.statementNumber ?? id);
      const ref = rawRef.replace(/[^a-zA-Z0-9._-]/g, "-");
      return new NextResponse(new Uint8Array(pdf), {
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="statement-${ref}.pdf"`,
          "Cache-Control": "private, no-store",
        },
      });
    }
    return NextResponse.json(read.vm);
  } catch (error) {
    captureError(error, { scope: "api.settlements.statement.GET" });
    return NextResponse.json({ error: "Failed to build statement" }, { status: 500 });
  }
}

/** Explicit manual resend. A per-click request id prevents transport replays. */
export async function POST(request: NextRequest) {
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;

  const body = parseOr400(
    statementActionSchema,
    await request.json().catch(() => null)
  );
  if (body instanceof NextResponse) return body;

  try {
    // Preflight gives the operator an actionable lifecycle/not-found response.
    // The email helper re-reads immediately before rendering; network I/O stays
    // outside DB transactions, so the accepted resend linearizes at that read.
    const read = await readStatementForSettlement(org.orgId, body.id);
    if (read.status === "not_found") {
      return NextResponse.json({ error: "Settlement not found" }, { status: 404 });
    }
    if (!isStatementDeliverable(read.settlementStatus)) {
      return NextResponse.json(
        { error: "Only Finalized or Paid statements can be emailed." },
        { status: 409 }
      );
    }

    const telegramId = body.channel === "telegram"
      ? await findDriverTelegramId(org.orgId, read.driverId)
      : null;
    if (body.channel === "telegram" && !telegramId) {
      return NextResponse.json(
        { error: "This driver is not linked to Telegram. Send by email instead." },
        { status: 422 }
      );
    }

    if (body.channel === "email") {
      if (!read.driverEmail?.trim()) {
        return NextResponse.json(
          { error: "This driver does not have an email address. Add one and try again." },
          { status: 422 }
        );
      }
      const readiness = emailDeliveryReadiness(org.orgId);
      if (!readiness.ready) {
        return NextResponse.json(
          { error: readiness.message, code: readiness.code },
          { status: readiness.code === "EMAIL_DISABLED_FOR_ORG" ? 409 : 503 }
        );
      }
    }

    const claimed = await claimStatementResend(org.orgId, body.id, body.requestId);
    if (!claimed) {
      return NextResponse.json({ sent: false, duplicate: true }, { status: 202 });
    }

    const emailDelivery = body.channel === "email"
      ? await sendStatementEmailWithOutcome(org.orgId, body.id, { manual: true })
      : null;
    const sent = body.channel === "telegram" && telegramId
      ? await sendStatementTelegram(org.orgId, body.id)
      : emailDelivery?.sent === true;
    if (!sent) {
      let failureRecorded = true;
      if (emailDelivery && !emailDelivery.ambiguous) {
        failureRecorded = await recordStatementDeliveryFailure(
          org.orgId,
          body.id,
          body.requestId
        );
      }
      if (
        body.channel === "telegram" ||
        emailDelivery?.ambiguous ||
        !failureRecorded
      ) {
        return NextResponse.json(
          {
            sent: false,
            code: "STATEMENT_DELIVERY_UNCONFIRMED",
            error:
              `The delivery provider did not confirm whether the statement was accepted. ` +
              `Do not resend. Give support reference ${body.requestId}.`,
            reference: body.requestId,
          },
          { status: 503 }
        );
      }
      return NextResponse.json(
        {
          error:
            "Statement email was not sent. Confirm the driver email and mail delivery settings, then try again.",
        },
        { status: 422 }
      );
    }
    const receiptRecorded = await recordStatementDeliverySuccess(
      org.orgId,
      body.id,
      body.requestId,
      body.channel,
      org
    );
    if (!receiptRecorded) {
      return NextResponse.json(
        {
          sent: true,
          recorded: false,
          code: "STATEMENT_DELIVERY_RECEIPT_PENDING",
          error:
            `The provider accepted the statement, but its delivery receipt could not be recorded. ` +
            `Do not resend. Give support reference ${body.requestId}.`,
          reference: body.requestId,
        },
        { status: 503 }
      );
    }
    return NextResponse.json({ sent: true, channel: body.channel });
  } catch (error) {
    captureError(error, { scope: "api.settlements.statement.POST", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to resend statement" }, { status: 500 });
  }
}
