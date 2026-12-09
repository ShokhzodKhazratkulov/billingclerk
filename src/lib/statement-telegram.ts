import "server-only";

import prisma from "@/lib/db";
import { captureError } from "@/lib/observe";
import { renderStatementPdf } from "@/lib/pdf/statement-pdf";
import { formatUSD } from "@/lib/money";
import { isStatementDeliverable, readStatementForSettlement } from "@/lib/statement-read";
import { sendDriverStatementPdf } from "@/lib/telegram/send-driver";

export async function findDriverTelegramId(orgId: string, driverId: string): Promise<string | null> {
  const link = await prisma.telegramUser.findFirst({
    where: { orgId, driverId, role: "driver" },
    select: { telegramId: true },
  });
  return link?.telegramId ?? null;
}

/** Re-reads lifecycle + PDF at the delivery edge; never sends Draft/Voided. */
export async function sendStatementTelegram(
  orgId: string,
  settlementId: string
): Promise<boolean> {
  try {
    const read = await readStatementForSettlement(orgId, settlementId);
    if (read.status !== "ok" || !isStatementDeliverable(read.settlementStatus)) return false;
    // Bind the recipient from the same authoritative read used to build the
    // PDF. The route's lookup is UX preflight only; a financial document never
    // trusts a caller-supplied or stale chat id.
    const telegramId = await findDriverTelegramId(orgId, read.driverId);
    if (!telegramId) return false;
    const pdf = await renderStatementPdf(read.vm);
    const ref = read.vm.meta.statementNumber ?? settlementId;
    await sendDriverStatementPdf(
      telegramId,
      pdf,
      `${ref}.pdf`,
      `Settlement statement #${ref} · Payout ${formatUSD(read.vm.moneySummary.payoutCents)}`
    );
    return true;
  } catch (error) {
    captureError(error, { scope: "statement-telegram.send", extra: { orgId, settlementId } });
    return false;
  }
}
