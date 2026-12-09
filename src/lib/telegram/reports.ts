/**
 * Read-side report builders shared by the bot's slash-commands, the NL-query
 * intents, and the daily cron. Every function returns a ready-to-send
 * parse_mode:"HTML" string (dynamic values escaped via esc()) — or a small
 * structured result for the digest to compose. All money is integer cents via
 * money.ts; never compute money here.
 *
 * Invoice/AR conventions (match /api/cron/billing and createInvoice; status sets
 * come from invoice-status.ts — Phase C, no hand-rolled literals):
 *  - A load is BILLABLE-but-unbilled when status='Delivered' AND
 *    financials.invoiceStatus is NOT any BILLED status (Invoiced|Sent|Overdue|
 *    Paid). The cron auto-derives 'Overdue' from 'Invoiced'/'Sent', so a billed
 *    past-due load carries 'Overdue' — excluding only Invoiced/Paid would
 *    wrongly report it as unbilled.
 *  - A load is OVERDUE when invoiceStatus is billed-unpaid (Invoiced|Sent|
 *    Overdue), paidDate is null, and dueDate is before today (UTC, day-granular
 *    — same authority as the cron).
 */
import prisma from "@/lib/db";
import { formatUSD, invoiceFaceValueCents } from "@/lib/money";
import { dayNumberUTC } from "@/lib/date-utils";
import { BILLED_INVOICE_STATUSES, BILLED_UNPAID_INVOICE_STATUSES } from "@/lib/invoice-status";
import { appUrl, esc, richTableHtml, RICH_TABLE_MAX_ROWS } from "@/lib/telegram/format";
import type { Prisma } from "@prisma/client";
import { HAULSPAN_IDENTITY } from "@/brand/identity";
import { operationalMoney } from "@/lib/load-money";
// Load/Financials are RLS-governed (P3). Each builder REQUIRES a `db` — a
// withOrg transaction client that has set the `app.current_org` GUC — so a
// caller wraps the whole report in one withOrg(orgId, tx => report(orgId, tx)).
// Under the prod rls_app role (NOBYPASSRLS) a bare-prisma read with no GUC would
// be denied, so the tx is load-bearing; making `db` required lets the compiler
// enforce it (every call site already passes one). Composing builders
// (dailyDigest, overdueReport) thread their db into the leaf builders they call.
type Db = Prisma.TransactionClient | typeof prisma;

// Re-export the single date-utils authority so existing importers of this symbol
// from reports.ts keep working unchanged (it's also imported above for local use).
export { dayNumberUTC };

export {
  resolveRange,
  revenueData,
  revenueReport,
  revenueRichHtml,
  revenueText,
} from "./revenue-report";
export type { RevenueData } from "./revenue-report";

export interface UnbilledRow {
  loadId: string;
  loadRef: string;
  customerName: string;
  grossRate: number;
  deliveryDate: Date | null;
}

/** Loads delivered but not yet invoiced (the #1 cash leak) — row data.
 *  Phase C consumer sweep: excludes EVERY billed status (Invoiced|Sent|Overdue|
 *  Paid) via the shared BILLED_INVOICE_STATUSES — not a hand-rolled
 *  [Invoiced,Paid] literal. Once the cron derives 'Overdue' from 'Invoiced'/
 *  'Sent', a billed past-due Delivered load carries 'Overdue'; the old literal
 *  would have reported that ALREADY-INVOICED load as "not invoiced" in the
 *  digest with a /invoice prompt — a false cash-leak signal + double-invoice
 *  nudge. */
export async function unbilledRows(orgId: string, db: Db): Promise<UnbilledRow[]> {
  const loads = await db.load.findMany({
    where: {
      orgId,
      status: "Delivered",
      // OWNER RULE (locked): a COD load is collected as cash at delivery and never
      // invoiced — it must NOT surface as "delivered but not invoiced" (that would
      // be a false cash-leak nudge prompting an invoice that should never exist).
      // Positive predicate (C-1: paymentMethod NOT NULL, "BILL" default).
      paymentMethod: "BILL",
      financials: { invoiceStatus: { notIn: [...BILLED_INVOICE_STATUSES] } }, // prisma-not-ok: invoiceStatus NOT NULL — no NULL row to drop
    },
    include: { financials: true },
    orderBy: { deliveryDate: "asc" },
  });
  return loads.map((l) => ({
    loadId: l.id,
    loadRef: String(l.loadNumber ?? l.id),
    customerName: l.customerName,
    grossRate: l.financials
      ? invoiceFaceValueCents(l.financials.grossRate, l.financials.invoiceAccessorialCents)
      : 0,
    deliveryDate: l.deliveryDate,
  }));
}

/** Plain-HTML render of unbilled rows (fallback + digest surfaces). */
export function unbilledText(rows: UnbilledRow[]): string {
  if (rows.length === 0) return "✅ Nothing unbilled — every delivered load is invoiced.";
  const total = rows.reduce((s, r) => s + r.grossRate, 0);
  const shown = rows.slice(0, RICH_TABLE_MAX_ROWS);
  const lines = shown.map((r) => `• ${esc(r.customerName)} — load ${esc(r.loadRef)} (${formatUSD(r.grossRate)})`);
  const more = rows.length > shown.length ? `\n<i>…and ${rows.length - shown.length} more — see the dashboard.</i>` : "";
  return (
    `🧾 <b>Delivered but NOT invoiced</b> — ${rows.length} load(s), ${formatUSD(total)}\n\n` +
    lines.join("\n") +
    more +
    `\n\n<i>Use /invoice &lt;load&gt; to bill one.</i>`
  );
}

export async function unbilledReport(orgId: string, db: Db): Promise<string> {
  return unbilledText(await unbilledRows(orgId, db));
}

/** "showing X–Y of N" window note when a table is paginated (offset > 0 or truncated). */
function windowNote(offset: number, shown: number, totalRows: number): string {
  if (totalRows <= RICH_TABLE_MAX_ROWS && offset === 0) return "";
  return `<p><i>Showing ${offset + 1}–${offset + shown} of ${totalRows}.</i></p>`;
}

/** Linked "…and N more" trailer — deep link beats a dead sentence. */
function moreLink(remaining: number, path: string): string {
  if (remaining <= 0) return "";
  return `<p>…and ${remaining} more — <a href="${appUrl(path)}">open in ${HAULSPAN_IDENTITY.webProductName}</a> or tap Next below.</p>`;
}

/** Rich-message (sendRichMessage) HTML for the unbilled report — a real table.
 *  `offset` pages through rows RICH_TABLE_MAX_ROWS at a time (Next button). */
export function unbilledRichHtml(rows: UnbilledRow[], offset = 0): string {
  const total = rows.reduce((s, r) => s + r.grossRate, 0);
  const shown = rows.slice(offset, offset + RICH_TABLE_MAX_ROWS);
  const table = richTableHtml(
    ["Broker", "Load", "Amount", "Delivered"],
    shown.map((r) => [r.customerName, r.loadRef, formatUSD(r.grossRate), r.deliveryDate?.toISOString().slice(0, 10) ?? "—"]),
    ["left", "left", "right", "right"]
  );
  return (
    `<h2>🧾 Delivered but NOT invoiced</h2>` +
    `<p><b>${rows.length} load(s) · ${formatUSD(total)}</b></p>` +
    windowNote(offset, shown.length, rows.length) +
    table +
    moreLink(rows.length - offset - shown.length, "/billing") +
    `<p><i>Tap 🧾 below to invoice a load, or /invoice &lt;load&gt;.</i></p>`
  );
}

export interface OverdueRow {
  loadRef: string;
  loadId: string;
  customerName: string;
  grossRate: number;
  daysLate: number;
}

/** Billed + unpaid + past due. Returns rows so callers can attach buttons.
 *  Phase C: the status set is Invoiced|Sent|Overdue (NOT "Invoiced" alone) — once
 *  the daily cron auto-derives "Overdue", a long-past-due row carries "Overdue"
 *  instead of "Invoiced", and an "Invoiced"-only filter would silently EMPTY this
 *  digest of exactly the most-overdue invoices. All three are billed-and-open; the
 *  daysLate>0 math below still gates the actual past-due-ness. */
export async function overdueRows(orgId: string, db: Db): Promise<OverdueRow[]> {
  const loads = await db.load.findMany({
    where: {
      orgId,
      // OWNER RULE (locked): a COD load is collected as cash at delivery and never
      // dunned — exclude it from the operator's overdue digest (the source of the
      // Remind/Mark-paid/Snooze cards + per-broker reminder emails). Positive
      // predicate (C-1: paymentMethod NOT NULL, "BILL" default).
      paymentMethod: "BILL",
      financials: { invoiceStatus: { in: [...BILLED_UNPAID_INVOICE_STATUSES] }, paidDate: null, dueDate: { not: null } }, // prisma-not-ok: nullable, {not:null} = 'has a due date' is the intent
    },
    include: { financials: true },
  });
  const today = dayNumberUTC(new Date());
  const rows: OverdueRow[] = [];
  for (const l of loads) {
    const due = l.financials?.dueDate;
    if (!due) continue;
    const daysLate = today - dayNumberUTC(new Date(due));
    if (daysLate > 0) {
      rows.push({
        loadRef: l.loadNumber ?? l.id,
        loadId: l.id,
        customerName: l.customerName,
        grossRate: l.financials
          ? invoiceFaceValueCents(l.financials.grossRate, l.financials.invoiceAccessorialCents)
          : 0,
        daysLate,
      });
    }
  }
  rows.sort((a, b) => b.daysLate - a.daysLate);
  return rows;
}

/** Plain-HTML render of overdue rows (fallback + digest surfaces). */
export function overdueText(rows: OverdueRow[]): string {
  if (rows.length === 0) return "✅ No overdue invoices.";
  const total = rows.reduce((s, r) => s + r.grossRate, 0);
  const shown = rows.slice(0, RICH_TABLE_MAX_ROWS);
  const lines = shown.map(
    (r) => `🔴 ${r.daysLate}d late — ${esc(r.customerName)}: load ${esc(r.loadRef)} (${formatUSD(r.grossRate)})`
  );
  const more = rows.length > shown.length ? `\n<i>…and ${rows.length - shown.length} more — see the dashboard.</i>` : "";
  return `⏰ <b>Overdue invoices</b> — ${rows.length}, ${formatUSD(total)}\n\n` + lines.join("\n") + more;
}

export async function overdueReport(orgId: string, db: Db): Promise<string> {
  return overdueText(await overdueRows(orgId, db));
}

/** Rich-message (sendRichMessage) HTML for the overdue report — a real table,
 *  sorted most-late first (overdueRows already sorts). */
export function overdueRichHtml(rows: OverdueRow[], offset = 0): string {
  const total = rows.reduce((s, r) => s + r.grossRate, 0);
  const shown = rows.slice(offset, offset + RICH_TABLE_MAX_ROWS);
  const table = richTableHtml(
    ["Days late", "Broker", "Load", "Amount"],
    shown.map((r) => [`${r.daysLate}d`, r.customerName, r.loadRef, formatUSD(r.grossRate)]),
    ["right", "left", "left", "right"]
  );
  return (
    `<h2>⏰ Overdue invoices</h2><p><b>${rows.length} · ${formatUSD(total)}</b></p>` +
    windowNote(offset, shown.length, rows.length) +
    table +
    moreLink(rows.length - offset - shown.length, "/billing")
  );
}

/** Loads stuck: not delivered yet and past their pickup date by >N days. */
export async function stuckLoads(orgId: string, staleDays = 3, db: Db): Promise<string[]> {
  const cutoff = new Date();
  cutoff.setUTCDate(cutoff.getUTCDate() - staleDays);
  const loads = await db.load.findMany({
    where: {
      orgId,
      status: { not: "Delivered" }, // prisma-not-ok: status NOT NULL — no NULL row to drop
      pickupDate: { not: null, lt: cutoff }, // prisma-not-ok: nullable, {not:null} = 'has a pickup date' is the intent
    },
    orderBy: { pickupDate: "asc" },
  });
  return loads.map((l) => {
    const ref = l.loadNumber ?? l.id;
    return `🟠 ${esc(l.status)} — ${esc(l.customerName)}: load ${esc(ref)} (picked up ${l.pickupDate?.toISOString().slice(0, 10)})`;
  });
}

/** Per-load P&L. Resolver REFUSES on 0 or >1 matches (never guesses). */
export async function loadMargin(ref: string, orgId: string, db: Db): Promise<string> {
  const matches = await db.load.findMany({
    where: { orgId, OR: [{ id: ref }, { loadNumber: ref }] },
    include: {
      financials: true,
      compensation: true,
      tripLoads: {
        where: { removedAt: null },
        take: 1,
        include: { trip: true },
      },
    },
  });
  if (matches.length === 0) return `❌ No load found matching '${esc(ref)}'.`;
  if (matches.length > 1)
    return `⚠️ ${matches.length} loads match '${esc(ref)}'. Use the exact load id to disambiguate.`;

  const l = matches[0];
  const fin = l.financials;
  const money = operationalMoney(l);
  const trip = l.tripLoads[0]?.trip ?? null;
  if (trip) {
    const tripHref = appUrl(`/trips?trip=${encodeURIComponent(trip.id)}`);
    return (
      `💰 <b>Load ${esc(l.loadNumber ?? l.id)}</b> — ${esc(l.customerName)}\n` +
      `${esc(l.origin)} → ${esc(l.destination)}\n\n` +
      `${money ? `Gross revenue: ${formatUSD(money.gross)}\n` : "Gross revenue: not recorded\n"}` +
      `Driver pay and contribution are calculated once for <a href="${tripHref}">Trip ${esc(trip.tripNumber)}</a>, not per Load.\n` +
      `Trip status: ${esc(trip.status)} · Load status: ${esc(l.status)}`
    );
  }
  if (!fin || !money) return `Load ${esc(ref)} has no financials recorded.`;
  const marginPct = money.gross > 0 ? Math.round((money.net / money.gross) * 100) : 0;
  return (
    `💰 <b>Load ${esc(l.loadNumber ?? l.id)}</b> — ${esc(l.customerName)}\n` +
    `${esc(l.origin)} → ${esc(l.destination)}\n\n` +
    `Gross: ${formatUSD(money.gross)}\n` +
    `Driver pay: ${formatUSD(money.driverPay)}\n` +
    `Contribution: ${formatUSD(money.net)} (${marginPct}% margin)\n` +
    `Status: ${esc(l.status)} · Invoice: ${esc(fin.invoiceStatus)}`
  );
}

/** Look up a single invoice's status by load ref or invoice number. */
export async function invoiceLookup(ref: string, orgId: string, db: Db): Promise<string> {
  const loads = await db.load.findMany({
    where: {
      orgId,
      OR: [{ id: ref }, { loadNumber: ref }, { financials: { invoiceNumber: ref } }],
    },
    include: { financials: true },
  });
  if (loads.length === 0) return `❌ No invoice/load found matching '${esc(ref)}'.`;
  if (loads.length > 1) return `⚠️ ${loads.length} matches for '${esc(ref)}'. Use the exact id.`;
  const l = loads[0];
  const fin = l.financials;
  if (!fin) return `Load ${esc(ref)} has no financials yet.`;
  const paid = fin.paidDate ? `✅ Paid ${fin.paidDate.toISOString().slice(0, 10)}` : `⏳ ${esc(fin.invoiceStatus)}`;
  const due = fin.dueDate ? ` · due ${fin.dueDate.toISOString().slice(0, 10)}` : "";
  return (
    `🧾 <b>${esc(fin.invoiceNumber ?? `Load ${l.loadNumber ?? l.id}`)}</b> — ${esc(l.customerName)}\n` +
    `${formatUSD(invoiceFaceValueCents(fin.grossRate, fin.invoiceAccessorialCents))} · ${paid}${due}`
  );
}

/** The morning "what needs you today" digest — composes the three signals. */
export async function dailyDigest(orgId: string, db: Db): Promise<string> {
  return dailyDigestText(await todayData(orgId, db));
}

/** Plain-HTML digest render from pre-fetched TodayData (cron + rich fallback). */
export function dailyDigestText(d: TodayData): string {
  const sections: string[] = [];

  if (d.overdue.length) {
    const total = d.overdue.reduce((s, r) => s + r.grossRate, 0);
    sections.push(
      `⏰ <b>${d.overdue.length} overdue invoice(s)</b> (${formatUSD(total)})\n` +
        d.overdue
          .slice(0, 5)
          .map((r) => `   🔴 ${r.daysLate}d — ${esc(r.customerName)} load ${esc(r.loadRef)} (${formatUSD(r.grossRate)})`)
          .join("\n")
    );
  }
  if (d.unbilled.length) {
    const total = d.unbilled.reduce((s, r) => s + r.grossRate, 0);
    sections.push(
      `🧾 <b>${d.unbilled.length} delivered, not invoiced</b> (${formatUSD(total)})\n` +
        `   Use /unbilled to see them.`
    );
  }
  if (d.stuck.length) {
    sections.push(`🟠 <b>${d.stuck.length} stuck load(s)</b>\n` + d.stuck.slice(0, 5).map((s) => `   ${s}`).join("\n"));
  }

  if (sections.length === 0) return "☀️ <b>All clear</b> — nothing overdue, unbilled, or stuck. Nice.";
  return `☀️ <b>What needs you today</b>\n\n` + sections.join("\n\n");
}

/** Data for the rich /today digest — same three reads as dailyDigest, kept
 *  SEQUENTIAL for the interactive-tx client (see dailyDigest's comment). */
export interface TodayData {
  overdue: OverdueRow[];
  unbilled: UnbilledRow[];
  stuck: string[];
}

export async function todayData(orgId: string, db: Db): Promise<TodayData> {
  const overdue = await overdueRows(orgId, db);
  const unbilled = await unbilledRows(orgId, db);
  const stuck = await stuckLoads(orgId, 3, db);
  return { overdue, unbilled, stuck };
}

/**
 * Rich /today digest — one collapsible <details> section per topic so the
 * owner taps only what needs attention. The urgent section (overdue) opens
 * expanded; the rest stay collapsed behind their count + total.
 */
export function todayRichHtml(d: TodayData): string {
  if (d.overdue.length === 0 && d.unbilled.length === 0 && d.stuck.length === 0) {
    return `<h2>☀️ All clear</h2><p>Nothing overdue, unbilled, or stuck. Nice.</p>`;
  }
  const sections: string[] = [];
  if (d.overdue.length) {
    const total = d.overdue.reduce((s, r) => s + r.grossRate, 0);
    sections.push(
      `<details open><summary>⏰ ${d.overdue.length} overdue · ${formatUSD(total)}</summary>` +
        overdueRichHtml(d.overdue) +
        `</details>`
    );
  }
  if (d.unbilled.length) {
    const total = d.unbilled.reduce((s, r) => s + r.grossRate, 0);
    sections.push(
      `<details><summary>🧾 ${d.unbilled.length} delivered, not invoiced · ${formatUSD(total)}</summary>` +
        unbilledRichHtml(d.unbilled) +
        `</details>`
    );
  }
  if (d.stuck.length) {
    sections.push(
      `<details><summary>🟠 ${d.stuck.length} stuck load(s)</summary>` +
        // <br> is not in the rich-HTML tag list — one <p> per line is.
        d.stuck.slice(0, RICH_TABLE_MAX_ROWS).map((s) => `<p>${s}</p>`).join("") +
        `</details>`
    );
  }
  return `<h2>☀️ What needs you today</h2>` + sections.join("");
}

// ── Entity lists (T1b): drivers / loads / brokers as rich tables ────────────
// The NL classifier + /drivers /loads /brokers commands all land here. Same
// pattern as unbilled/overdue: a *Rows fetch, a *RichHtml table (paginated by
// offset), and a *Text plain fallback that caps identically.

export interface DriverListRow {
  name: string;
  status: string;
  unitNumber: string | null;
  activeLoads: number;
  marginPercent: number;
}

export async function driverRows(orgId: string, db: Db): Promise<DriverListRow[]> {
  const drivers = await db.driver.findMany({
    where: { orgId },
    select: {
      name: true,
      status: true,
      truck: { select: { unitNumber: true } },
      marginPercent: true,
      _count: { select: { loads: { where: { status: { in: ["Pending", "InTransit"] } } } } },
    },
    orderBy: [{ status: "asc" }, { name: "asc" }], // Active before Inactive, then A–Z
  });
  return drivers.map((d) => ({
    name: d.name,
    status: d.status,
    unitNumber: d.truck?.unitNumber ?? null,
    activeLoads: d._count.loads,
    marginPercent: d.marginPercent,
  }));
}

export function driversText(rows: DriverListRow[]): string {
  if (rows.length === 0) return "🚛 No drivers yet — add one on the Drivers page.";
  const shown = rows.slice(0, RICH_TABLE_MAX_ROWS);
  const lines = shown.map(
    (r) => `• ${esc(r.name)} — ${esc(r.status)}, ${r.activeLoads} active load(s), cut ${r.marginPercent}%`
  );
  const more = rows.length > shown.length ? `\n<i>…and ${rows.length - shown.length} more — see the dashboard.</i>` : "";
  return `🚛 <b>Drivers</b> — ${rows.length}\n\n` + lines.join("\n") + more;
}

export function driversRichHtml(rows: DriverListRow[], offset = 0): string {
  if (rows.length === 0) return `<h2>🚛 Drivers</h2><p>No drivers yet — add one on the Drivers page.</p>`;
  const shown = rows.slice(offset, offset + RICH_TABLE_MAX_ROWS);
  const table = richTableHtml(
    ["Driver", "Status", "Truck", "Active", "Cut %"],
    shown.map((r) => [r.name, r.status, r.unitNumber ?? "—", String(r.activeLoads), `${r.marginPercent}%`]),
    ["left", "left", "left", "right", "right"]
  );
  return (
    `<h2>🚛 Drivers</h2><p><b>${rows.length} total</b></p>` +
    windowNote(offset, shown.length, rows.length) +
    table +
    moreLink(rows.length - offset - shown.length, "/drivers")
  );
}

export interface LoadListRow {
  loadRef: string;
  status: string;
  customerName: string;
  driverAssigned: string | null;
  grossRate: number;
  pickupDate: Date | null;
}

/** Loads, optionally filtered to one canonical status; newest pickup first.
 *  Unfiltered defaults to the working set (Pending + InTransit) — "show my
 *  loads" means the board, not 1,300 historical rows. */
export async function loadRows(orgId: string, status: string | null, db: Db): Promise<LoadListRow[]> {
  const loads = await db.load.findMany({
    where: { orgId, status: status ?? { in: ["Pending", "InTransit"] } },
    include: { financials: true },
    orderBy: [{ pickupDate: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
    take: 200, // hard ceiling: chat is a window, the dashboard is the archive
  });
  return loads.map((l) => ({
    loadRef: String(l.loadNumber ?? l.id),
    status: l.status,
    customerName: l.customerName,
    driverAssigned: l.driverAssigned,
    grossRate: l.financials?.grossRate ?? 0,
    pickupDate: l.pickupDate,
  }));
}

export function loadsText(rows: LoadListRow[], label: string): string {
  if (rows.length === 0) return `📦 No ${esc(label)} loads.`;
  const shown = rows.slice(0, RICH_TABLE_MAX_ROWS);
  const lines = shown.map(
    (r) =>
      `• ${esc(r.loadRef)} — ${esc(r.status)}, ${esc(r.customerName)}, ` +
      `${r.driverAssigned ? esc(r.driverAssigned) : "unassigned"} (${formatUSD(r.grossRate)})`
  );
  const more = rows.length > shown.length ? `\n<i>…and ${rows.length - shown.length} more — see the dashboard.</i>` : "";
  return `📦 <b>Loads — ${esc(label)}</b> (${rows.length})\n\n` + lines.join("\n") + more;
}

export function loadsRichHtml(rows: LoadListRow[], label: string, offset = 0): string {
  if (rows.length === 0) return `<h2>📦 Loads — ${esc(label)}</h2><p>None.</p>`;
  const shown = rows.slice(offset, offset + RICH_TABLE_MAX_ROWS);
  const table = richTableHtml(
    ["Load", "Status", "Broker", "Driver", "Amount", "Pickup"],
    shown.map((r) => [
      r.loadRef,
      r.status,
      r.customerName,
      r.driverAssigned ?? "—",
      formatUSD(r.grossRate),
      r.pickupDate?.toISOString().slice(0, 10) ?? "—",
    ]),
    ["left", "left", "left", "left", "right", "right"]
  );
  return (
    `<h2>📦 Loads — ${esc(label)}</h2><p><b>${rows.length} load(s)</b></p>` +
    windowNote(offset, shown.length, rows.length) +
    table +
    moreLink(rows.length - offset - shown.length, "/dispatch")
  );
}

export interface CustomerListRow {
  name: string;
  status: string;
  loadCount: number;
  owedCents: number;
}

/** Brokers by open receivable (Invoiced/Sent/Overdue, unpaid), biggest first. */
export async function customerRows(orgId: string, db: Db): Promise<CustomerListRow[]> {
  const customers = await db.customer.findMany({
    where: { orgId },
    select: {
      name: true,
      status: true,
      loads: {
        select: { financials: { select: { grossRate: true, invoiceAccessorialCents: true, invoiceStatus: true, paidDate: true } } },
      },
    },
  });
  const rows = customers.map((c) => {
    let owed = 0;
    for (const l of c.loads) {
      const f = l.financials;
      // Billed-unpaid set from invoice-status.ts (Phase C dedup — was a literal
      // twin of BILLED_UNPAID_INVOICE_STATUSES; same values, one authority).
      if (f && !f.paidDate && (BILLED_UNPAID_INVOICE_STATUSES as readonly string[]).includes(f.invoiceStatus)) {
        owed += invoiceFaceValueCents(f.grossRate, f.invoiceAccessorialCents);
      }
    }
    return { name: c.name, status: c.status, loadCount: c.loads.length, owedCents: owed };
  });
  rows.sort((a, b) => b.owedCents - a.owedCents || b.loadCount - a.loadCount);
  return rows;
}

export function customersText(rows: CustomerListRow[]): string {
  if (rows.length === 0) return "🏢 No brokers yet.";
  const shown = rows.slice(0, RICH_TABLE_MAX_ROWS);
  const lines = shown.map(
    (r) =>
      `• ${esc(r.name)}${r.status === "Blocked" ? " 🚫" : ""} — ${r.loadCount} load(s), owes ${formatUSD(r.owedCents)}`
  );
  const more = rows.length > shown.length ? `\n<i>…and ${rows.length - shown.length} more — see the dashboard.</i>` : "";
  return `🏢 <b>Brokers</b> — ${rows.length}\n\n` + lines.join("\n") + more;
}

export function customersRichHtml(rows: CustomerListRow[], offset = 0): string {
  if (rows.length === 0) return `<h2>🏢 Brokers</h2><p>No brokers yet.</p>`;
  const shown = rows.slice(offset, offset + RICH_TABLE_MAX_ROWS);
  const table = richTableHtml(
    ["Broker", "Status", "Loads", "Owes"],
    shown.map((r) => [r.name, r.status === "Blocked" ? "🚫 Blocked" : r.status, String(r.loadCount), formatUSD(r.owedCents)]),
    ["left", "left", "right", "right"]
  );
  return (
    `<h2>🏢 Brokers</h2><p><b>${rows.length} total</b></p>` +
    windowNote(offset, shown.length, rows.length) +
    table +
    moreLink(rows.length - offset - shown.length, "/customers")
  );
}
