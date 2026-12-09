/** Trip-aware revenue reporting for Telegram surfaces. */
import "server-only";

import prisma from "@/lib/db";
import { formatUSD } from "@/lib/money";
import { readRevenueEvents, summarizeRevenueEvents } from "@/lib/revenue-summary";
import { esc, richTableHtml } from "@/lib/telegram/format";
import type { Prisma } from "@prisma/client";

type Db = Prisma.TransactionClient | typeof prisma;

/** Resolve a date-range keyword/explicit window to a {gte,lte} pair (UTC). */
export function resolveRange(
  range?: { from?: string; to?: string; keyword?: string } | null
): { gte: Date; lte: Date; label: string } {
  const now = new Date();
  const startOfDay = (date: Date) =>
    new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const endOfDay = (date: Date) =>
    new Date(
      Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate(),
        23,
        59,
        59,
        999
      )
    );

  if (range?.from || range?.to) {
    const gte = range.from ? new Date(range.from) : new Date(0);
    const lte = range.to ? endOfDay(new Date(range.to)) : endOfDay(now);
    return { gte, lte, label: "the selected range" };
  }

  const keyword = (range?.keyword ?? "this_week").toLowerCase();
  const day = now.getUTCDay();
  switch (keyword) {
    case "today":
      return { gte: startOfDay(now), lte: endOfDay(now), label: "today" };
    case "yesterday": {
      const yesterday = new Date(now);
      yesterday.setUTCDate(yesterday.getUTCDate() - 1);
      return {
        gte: startOfDay(yesterday),
        lte: endOfDay(yesterday),
        label: "yesterday",
      };
    }
    case "last_week": {
      const mondayThis = new Date(now);
      mondayThis.setUTCDate(now.getUTCDate() - ((day + 6) % 7));
      const start = new Date(mondayThis);
      start.setUTCDate(mondayThis.getUTCDate() - 7);
      const end = new Date(mondayThis);
      end.setUTCDate(mondayThis.getUTCDate() - 1);
      return { gte: startOfDay(start), lte: endOfDay(end), label: "last week" };
    }
    case "this_month": {
      const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      return { gte: start, lte: endOfDay(now), label: "this month" };
    }
    case "last_month": {
      const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
      const end = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0, 23, 59, 59, 999)
      );
      return { gte: start, lte: end, label: "last month" };
    }
    case "this_week":
    default: {
      const monday = new Date(now);
      monday.setUTCDate(now.getUTCDate() - ((day + 6) % 7));
      return { gte: startOfDay(monday), lte: endOfDay(now), label: "this week" };
    }
  }
}

export interface RevenueData {
  label: string;
  count: number;
  gross: number;
  net: number | null;
  tripCount: number;
  incompleteTripCount: number;
}

/** One revenue event per direct Load or completed Trip. */
export async function revenueData(
  orgId: string,
  range: { from?: string; to?: string; keyword?: string } | null,
  db: Db
): Promise<RevenueData> {
  const { gte, lte, label } = resolveRange(range);
  const summary = summarizeRevenueEvents(await readRevenueEvents(db, orgId, gte, lte));
  return {
    label,
    count: summary.loadCount,
    gross: summary.grossCents,
    net: summary.contributionComplete ? summary.netCents : null,
    tripCount: summary.tripCount,
    incompleteTripCount: summary.incompleteTripCount,
  };
}

export function revenueText(data: RevenueData): string {
  if (data.count === 0) return `📊 No loads ${esc(data.label)}.`;
  return (
    `📊 <b>Revenue &amp; contribution — ${esc(data.label)}</b>\n` +
    `Loads: ${data.count}\n` +
    `Gross: ${formatUSD(data.gross)}\n` +
    (data.net == null
      ? `Contribution: awaiting confirmed pay for ${data.incompleteTripCount} completed Trip${data.incompleteTripCount === 1 ? "" : "s"}`
      : `Contribution: ${formatUSD(data.net)}`)
  );
}

export async function revenueReport(
  orgId: string,
  range: { from?: string; to?: string; keyword?: string } | null,
  db: Db
): Promise<string> {
  return revenueText(await revenueData(orgId, range, db));
}

export function revenueRichHtml(data: RevenueData): string {
  const table = richTableHtml(
    ["Metric", "Value"],
    [
      ["Loads", String(data.count)],
      ["Gross", formatUSD(data.gross)],
      [
        "Contribution",
        data.net == null
          ? `Awaiting ${data.incompleteTripCount} Trip pay confirmation${data.incompleteTripCount === 1 ? "" : "s"}`
          : formatUSD(data.net),
      ],
    ],
    ["left", "right"]
  );
  return `<h2>📊 Revenue &amp; contribution — ${esc(data.label)}</h2>` + table;
}
