"use client";

import Link from "next/link";
import { EnvelopeSimple, Eye, PaperPlaneTilt } from "@/components/kit/icons";
import { toast } from "@/components/kit/toast";
import { KitButton } from "@/components/kit/button";
import { useConfirm } from "@/components/kit/confirm";
import { formatDateUTC } from "@/lib/date-utils";
import { formatUSD } from "@/lib/money";
import { isStatementDeliverableStatus, statementDeliveryChannels } from "@/lib/statement-delivery";
import type { StatementDeliveryChannel } from "@/lib/statement-delivery";
import { useMe } from "@/lib/hooks/use-me";
import { useSendWeeklyStatement, useWeeklyStatements } from "@/lib/hooks/use-weekly-statements";
import { EMPTY_LANE_TOTALS, type LaneTotals } from "@/lib/week-board-totals";

// LaneTotals/EMPTY_LANE_TOTALS now live in the pure, testable
// week-board-totals.ts (single source — see dispatch-week-board.tsx's totals
// memo); re-exported here so existing importers of this module keep working.
export { EMPTY_LANE_TOTALS, type LaneTotals };

/** Confirm copy for a statement send — exact recipient, period, channel. */
export function statementSendConfirmation(
  laneName: string,
  periodStart: string,
  periodEnd: string,
  channel: StatementDeliveryChannel
) {
  return {
    title: `Send ${laneName}'s weekly statement?`,
    body: `Sends the ${formatDateUTC(periodStart)} – ${formatDateUTC(periodEnd)} statement to ${laneName} by ${channel === "email" ? "email" : "Telegram"}. Review it first with "Preview statement" if you haven't.`,
    confirmLabel: channel === "email" ? "Send email" : "Send by Telegram",
    destructive: false,
  };
}

/**
 * Review-before-send gate: nothing leaves without an explicit yes. Exported as
 * a pure flow so the gate itself is regression-tested — a refactor that drops
 * the confirm await (send-on-click again) fails the unit test, not just review.
 */
export async function deliverStatement({
  statement,
  isPending,
  channel,
  laneName,
  periodStart,
  periodEnd,
  confirm,
  mutate,
}: {
  statement: { id: string } | undefined;
  isPending: boolean;
  channel: StatementDeliveryChannel;
  laneName: string;
  periodStart: string;
  periodEnd: string;
  confirm: (opts: { title: string; body: string; confirmLabel: string; destructive: boolean }) => Promise<boolean>;
  mutate: (input: { id: string; channel: StatementDeliveryChannel }) => void;
}): Promise<void> {
  if (!statement || isPending) return;
  const accepted = await confirm(statementSendConfirmation(laneName, periodStart, periodEnd, channel));
  if (!accepted) return;
  mutate({ id: statement.id, channel });
}

export function DispatchWeekRail({
  totals,
  laneName,
  driverId,
  periodStart,
  periodEnd,
}: {
  totals: LaneTotals;
  laneName: string;
  driverId: string | null;
  periodStart: string;
  periodEnd: string;
}) {
  const { data: me } = useMe();
  const canRead = !!driverId;
  const canDeliver = ["owner", "admin", "accountant"].includes(me?.role ?? "");
  const index = useWeeklyStatements(periodStart, periodEnd, canRead);
  const send = useSendWeeklyStatement(periodStart, periodEnd);
  const confirmDialog = useConfirm();
  const statement = index.data?.statements.find((row) => row.driverId === driverId);

  const deliver = (channel: StatementDeliveryChannel) => deliverStatement({
    statement,
    isPending: send.isPending,
    channel,
    laneName,
    periodStart,
    periodEnd,
    confirm: confirmDialog,
    mutate: (input) => send.mutate(input, {
      onSuccess: (result) => result.duplicate
        ? toast.info("This statement send was already processed.")
        : toast.success(`Statement sent by ${channel === "email" ? "email" : "Telegram"}.`),
      onError: (error) => toast.error(error.message),
    }),
  });

  return (
    <div className="space-y-2 border-b border-border-strong px-3 py-2 text-2xs tabular-nums" aria-label={`${laneName}: weekly totals`}>
      {totals.count === 0 ? <span className="text-muted-foreground">—</span> : <>
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-xs font-semibold text-foreground">{formatUSD(totals.gross)}</span>
          <span className="text-muted-foreground">Gross</span>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-foreground">{totals.count === 1 ? "1 load" : `${totals.count} loads`}</span>
          <span className="text-muted-foreground">Bill {totals.bill} · COD {totals.cod}</span>
        </div>
        <div className="flex items-baseline justify-between gap-2 border-t border-border-strong pt-1"><span className="text-muted-foreground">{formatUSD(totals.pay)}</span><span className="text-muted-foreground">Pay</span></div>
      </>}

      {canRead && index.isError && (
        <KitButton variant="ghost" size="sm" className="w-full justify-start px-2 text-xs text-destructive" onClick={() => index.refetch()}>
          Statements unavailable · Retry
        </KitButton>
      )}
      {canRead && !index.isPending && !index.isError && (
        <div className="space-y-1.5 border-t border-border-strong pt-2">
          {!statement ? (
            <Link className="font-medium text-primary hover:underline" href={`/settlements?driver=${encodeURIComponent(driverId ?? "")}&from=${periodStart}&to=${periodEnd}`}>
              Create statement
            </Link>
          ) : <>
            {/* BD-20: antd has no Slot primitive for asChild+Link composition —
                the adapter's documented answer is `href` pass-through (antd's
                own Button renders as `<a>` when given `href`). This trades
                Next's client-side transition for this one link (a settlement
                preview, not a hot path) for a real antd anchor button. */}
            <KitButton
              variant="ghost"
              size="sm"
              href={`/settlements/${encodeURIComponent(statement.id)}/statement`}
              className="w-full justify-start px-2 text-xs"
            >
              <Eye /> Preview statement
            </KitButton>
            {canDeliver && isStatementDeliverableStatus(statement.status) ? (
              <div className="flex gap-1">
                {statementDeliveryChannels(statement.telegramLinked).map((channel) => (
                  <KitButton key={channel} variant="outline" size="sm" className="flex-1 px-2 text-xs" disabled={send.isPending} onClick={() => deliver(channel)}>
                    {channel === "email" ? <EnvelopeSimple /> : <PaperPlaneTilt />}
                    {statement.telegramLinked ? (channel === "email" ? "Email" : "Telegram") : "Send statement"}
                  </KitButton>
                ))}
              </div>
            ) : !isStatementDeliverableStatus(statement.status) ? (
              <p className="text-muted-foreground">{statement.status} · finalize to send</p>
            ) : null}
            {statement.lastSent && (
              <p className="text-muted-foreground">
                Last sent: {formatDateUTC(statement.lastSent.sentAt, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} · {statement.lastSent.channel}
              </p>
            )}
          </>}
        </div>
      )}
    </div>
  );
}
