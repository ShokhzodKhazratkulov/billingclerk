/**
 * Shared report views: rich HTML + plain fallback + inline keyboard for the
 * paginated /unbilled and /overdue surfaces, used identically by the slash
 * commands (bot.ts), the NL executor (intents.ts), and the pagination
 * callbacks — so every path sends the same thing.
 *
 * Callback-data grammar (Telegram caps callback_data at 64 bytes; a cuid is
 * ~25 chars so every form fits):
 *   inv:<loadId>    invoice this unbilled load (idempotent — createInvoice's
 *                   atomic claim absorbs button double-taps, C-7)
 *   unbp:<offset>   next /unbilled page
 *   ovdp:<offset>   next /overdue page
 */
import { InlineKeyboard } from "grammy";
import { RICH_TABLE_MAX_ROWS } from "@/lib/telegram/format";
import {
  overdueRichHtml,
  overdueText,
  unbilledRichHtml,
  unbilledText,
  type OverdueRow,
  type UnbilledRow,
} from "@/lib/telegram/reports";

export interface ReportView {
  richHtml: string;
  plainText: string;
  keyboard?: InlineKeyboard;
}

/** One 🧾 button per visible unbilled row + a Next-page row when truncated. */
export function unbilledView(rows: UnbilledRow[], offset = 0): ReportView {
  const shown = rows.slice(offset, offset + RICH_TABLE_MAX_ROWS);
  const kb = new InlineKeyboard();
  for (const r of shown) kb.text(`🧾 Invoice ${r.loadRef}`, `inv:${r.loadId}`).row();
  const next = offset + shown.length;
  if (next < rows.length) kb.text(`Next ${Math.min(RICH_TABLE_MAX_ROWS, rows.length - next)} →`, `unbp:${next}`);
  return {
    richHtml: unbilledRichHtml(rows, offset),
    plainText: unbilledText(rows),
    keyboard: shown.length > 0 ? kb : undefined,
  };
}

/** Pagination-only keyboard — per-row overdue actions stay on their own cards. */
export function overdueView(rows: OverdueRow[], offset = 0): ReportView {
  const shown = rows.slice(offset, offset + RICH_TABLE_MAX_ROWS);
  const next = offset + shown.length;
  const keyboard =
    next < rows.length
      ? new InlineKeyboard().text(`Next ${Math.min(RICH_TABLE_MAX_ROWS, rows.length - next)} →`, `ovdp:${next}`)
      : undefined;
  return { richHtml: overdueRichHtml(rows, offset), plainText: overdueText(rows), keyboard };
}

// ── Entity lists (T1b) ──────────────────────────────────────────────────────
// Pagination callback grammar (64-byte cap holds):
//   drvp:<offset>            next drivers page
//   cusp:<offset>            next brokers page
//   ldp:<statusKey>:<offset> next loads page; statusKey "ws" = working set
//                            (Pending+InTransit, the unfiltered default)

import {
  driversRichHtml,
  driversText,
  loadsRichHtml,
  loadsText,
  customersRichHtml,
  customersText,
  type CustomerListRow,
  type DriverListRow,
  type LoadListRow,
} from "@/lib/telegram/reports";

function nextButton(rows: unknown[], offset: number, data: (next: number) => string): InlineKeyboard | undefined {
  const next = offset + Math.min(RICH_TABLE_MAX_ROWS, Math.max(rows.length - offset, 0));
  if (next >= rows.length) return undefined;
  return new InlineKeyboard().text(`Next ${Math.min(RICH_TABLE_MAX_ROWS, rows.length - next)} →`, data(next));
}

export function driversView(rows: DriverListRow[], offset = 0): ReportView {
  return {
    richHtml: driversRichHtml(rows, offset),
    plainText: driversText(rows),
    keyboard: nextButton(rows, offset, (n) => `drvp:${n}`),
  };
}

export function loadsView(rows: LoadListRow[], label: string, statusKey: string, offset = 0): ReportView {
  return {
    richHtml: loadsRichHtml(rows, label, offset),
    plainText: loadsText(rows, label),
    keyboard: nextButton(rows, offset, (n) => `ldp:${statusKey}:${n}`),
  };
}

export function customersView(rows: CustomerListRow[], offset = 0): ReportView {
  return {
    richHtml: customersRichHtml(rows, offset),
    plainText: customersText(rows),
    keyboard: nextButton(rows, offset, (n) => `cusp:${n}`),
  };
}
