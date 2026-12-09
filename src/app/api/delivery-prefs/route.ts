/**
 * Delivery preferences (Phase 1a-5 web-settings parity) — the same three
 * AppConfig-backed toggles the Telegram bot's /settings command exposes
 * (daily digest, invoice auto-email, statement auto-email). Web Settings and
 * the bot write the SAME AppConfig keys via the SAME lib helpers
 * (delivery-prefs.ts / telegram/settings.ts), so no sync work is needed here:
 * each surface just re-reads on its own render.
 *
 * GET   → the current trio. owner/admin only, mirroring /api/org's gate (the
 *         Company tab this rides next to) — this is org-level configuration,
 *         not a per-user preference.
 * PATCH → flip ONE toggle by key, then re-read and return the full fresh trio
 *         so the client cache is seeded with authoritative post-write state
 *         (never just echo back what the client sent).
 *
 * Thin route only — no business logic here. The three read/write helpers ARE
 * the logic; this route just gates + dispatches + re-reads.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400, deliveryPrefUpdateSchema } from "@/lib/validation";
import { captureError } from "@/lib/observe";
import { logAction } from "@/lib/audit";
import { clientIp } from "@/lib/client-ip";
import { withOrg } from "@/lib/with-org";
import {
  invoiceEmailEnabled,
  setInvoiceEmail,
  statementEmailEnabled,
  setStatementEmail,
} from "@/lib/delivery-prefs";
import { isDigestEnabled, setDigestEnabled } from "@/lib/telegram/settings";
import type { Prisma } from "@prisma/client";

/**
 * NOTE: there is deliberately no `dunning` key. The opt-in past-due-reminder
 * toggle it used to carry was deleted 2026-08-04 (§23 Decision 3, lever 2,
 * signed) along with the cron send loop it gated. Every toggle in this shape is
 * now operator- or document-delivery-facing; none of them can start an
 * unattended broker-chasing email stream.
 */
interface DeliveryPrefs {
  digest: boolean;
  invoiceEmail: boolean;
  statementEmail: boolean;
}

async function readAll(
  orgId: string,
  tx?: Prisma.TransactionClient
): Promise<DeliveryPrefs> {
  const [digest, invoiceEmail, statementEmail] = await Promise.all([
    isDigestEnabled(orgId, tx),
    invoiceEmailEnabled(orgId, tx),
    statementEmailEnabled(orgId, tx),
  ]);
  return { digest, invoiceEmail, statementEmail };
}

export async function GET() {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org;

  try {
    const prefs = await readAll(org.orgId);
    return NextResponse.json(prefs);
  } catch (error) {
    captureError(error, { scope: "api.delivery-prefs.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to load delivery preferences" }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org;

  const body = await request.json().catch(() => ({}));
  const parsed = parseOr400(deliveryPrefUpdateSchema, body);
  if (parsed instanceof NextResponse) return parsed;

  try {
    const prefs = await withOrg(org.orgId, async (tx) => {
      const before = await readAll(org.orgId, tx);
      switch (parsed.key) {
        case "digest":
          await setDigestEnabled(org.orgId, parsed.enabled, tx);
          break;
        case "invoiceEmail":
          await setInvoiceEmail(org.orgId, parsed.enabled, tx);
          break;
        case "statementEmail":
          await setStatementEmail(org.orgId, parsed.enabled, tx);
          break;
      }
      // Re-read inside the SAME transaction: the response and audit row both
      // describe the value that actually committed, never an optimistic echo.
      const after = await readAll(org.orgId, tx);
      await logAction(
        org,
        {
          action: "settings.deliveryPreference.update",
          entityType: "AppConfig",
          entityId: parsed.key,
          changes: {
            before: { [parsed.key]: before[parsed.key] },
            after: { [parsed.key]: after[parsed.key] },
          },
          route: "PATCH /api/delivery-prefs",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return after;
    });
    return NextResponse.json(prefs);
  } catch (error) {
    captureError(error, { scope: "api.delivery-prefs.PATCH", extra: { orgId: org.orgId, key: parsed.key } });
    return NextResponse.json({ error: "Failed to update delivery preferences" }, { status: 500 });
  }
}
