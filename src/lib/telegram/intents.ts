/**
 * Intent execution for the Telegram bot, via Prisma (not raw SQL). Ports the
 * hardened Python execute_intent + generate_report:
 *  - UPDATE_STATUS resolves a load by id OR loadNumber, and REFUSES on 0 or >1
 *    matches (never a bulk flip — the original "mark delivered" bug).
 *  - GET_REPORT returns a real 7-day aggregate (no fabricated numbers).
 */
import { formatUSD } from "@/lib/money";
import { HTML, esc } from "@/lib/telegram/format";
import { replyRichOrPlain } from "@/lib/telegram/send";
import type { Intent } from "@/lib/ai/intent";
import type { OrgContext } from "@/lib/telegram/org-context";
import {
  unbilledRows,
  unbilledText,
  overdueRows,
  overdueText,
  todayData,
  todayRichHtml,
  dailyDigestText,
  loadMargin,
  revenueData,
  revenueText,
  revenueRichHtml,
  invoiceLookup,
  driverRows,
  loadRows,
  customerRows,
} from "@/lib/telegram/reports";
import { unbilledView, overdueView, driversView, loadsView, customersView } from "@/lib/telegram/views";
import { createInvoice } from "@/lib/invoice";
import { withOrg } from "@/lib/with-org";
import { logAction, systemActor } from "@/lib/audit";
import { LOAD_STATUSES } from "@/lib/validation";
import { DELIVERED_DELAY_CLEAR } from "@/lib/load-status";
import { operationalMoney } from "@/lib/load-money";

// Tenant is resolved per-update (P5) by the allowlist middleware and read from
// ctx.orgId here — no hardcoded org. executeIntent receives a flavored OrgContext
// (the bot is typed on OrgContext), so ctx.orgId is guaranteed present.

/**
 * Map a free-form LLM status phrase to a CANONICAL Load status (matching the
 * Load_status_check DB constraint), or null if it isn't a real status. Handles
 * case + the "in transit"/"in-transit" → "InTransit" spelling the model favors.
 * Without this a loose phrasing would hit the DB CHECK and throw mid-bot.
 */
export function canonicalLoadStatus(raw: string): (typeof LOAD_STATUSES)[number] | null {
  const s = raw.trim().toLowerCase().replace(/[\s_-]+/g, "");
  const map: Record<string, (typeof LOAD_STATUSES)[number]> = {
    pending: "Pending",
    intransit: "InTransit",
    transit: "InTransit",
    delivered: "Delivered",
    delivery: "Delivered",
    cancelled: "Cancelled",
    canceled: "Cancelled",
  };
  return map[s] ?? null;
}

export async function executeIntent(ctx: OrgContext, intent: Intent): Promise<void> {
  const orgId = ctx.orgId;
  switch (intent.intent) {
    case "UPDATE_STATUS":
      await updateStatus(ctx, intent);
      return;
    case "GET_REPORT":
      // A driver-scoped ask keeps the legacy per-driver report; otherwise use
      // the date-range revenue report (NL "how much did I make this week").
      if (intent.target_driver) {
        await ctx.reply(await generateReport(orgId, intent.target_driver), HTML);
      } else {
        const d = await withOrg(orgId, (tx) => revenueData(orgId, { keyword: intent.date_range ?? "this_week" }, tx));
        if (d.count === 0) return void (await ctx.reply(revenueText(d), HTML));
        await replyRichOrPlain(ctx, revenueRichHtml(d), revenueText(d));
      }
      return;
    case "GET_UNBILLED": {
      const rows = await withOrg(orgId, (tx) => unbilledRows(orgId, tx));
      if (rows.length === 0) return void (await ctx.reply(unbilledText(rows), HTML));
      const v = unbilledView(rows);
      await replyRichOrPlain(ctx, v.richHtml, v.plainText, v.keyboard);
      return;
    }
    case "GET_OVERDUE": {
      const rows = await withOrg(orgId, (tx) => overdueRows(orgId, tx));
      if (rows.length === 0) return void (await ctx.reply(overdueText(rows), HTML));
      const v = overdueView(rows);
      await replyRichOrPlain(ctx, v.richHtml, v.plainText, v.keyboard);
      return;
    }
    case "GET_TODAY": {
      const d = await withOrg(orgId, (tx) => todayData(orgId, tx));
      await replyRichOrPlain(ctx, todayRichHtml(d), dailyDigestText(d));
      return;
    }
    case "LOOKUP_LOAD":
      if (!intent.load_id) {
        await ctx.reply("⚠️ Which load? Include the load id, e.g. 'what did load 4412 make'.");
        return;
      }
      await ctx.reply(await withOrg(orgId, (tx) => loadMargin(intent.load_id!, orgId, tx)), HTML);
      return;
    case "LOOKUP_INVOICE":
      if (!intent.load_id) {
        await ctx.reply("⚠️ Which invoice? Include the invoice or load number.");
        return;
      }
      await ctx.reply(await withOrg(orgId, (tx) => invoiceLookup(intent.load_id!, orgId, tx)), HTML);
      return;
    case "LIST_DRIVERS": {
      const rows = await withOrg(orgId, (tx) => driverRows(orgId, tx));
      const v = driversView(rows);
      await replyRichOrPlain(ctx, v.richHtml, v.plainText, v.keyboard);
      return;
    }
    case "LIST_LOADS": {
      // Free-form status phrasing → canonical (same mapper UPDATE_STATUS uses);
      // an unrecognized phrase falls back to the working set, never a DB throw.
      const canonical = intent.load_status ? canonicalLoadStatus(intent.load_status) : null;
      const label = canonical ?? "active";
      const rows = await withOrg(orgId, (tx) => loadRows(orgId, canonical, tx));
      const v = loadsView(rows, label, canonical ?? "ws");
      await replyRichOrPlain(ctx, v.richHtml, v.plainText, v.keyboard);
      return;
    }
    case "LIST_CUSTOMERS": {
      const rows = await withOrg(orgId, (tx) => customerRows(orgId, tx));
      const v = customersView(rows);
      await replyRichOrPlain(ctx, v.richHtml, v.plainText, v.keyboard);
      return;
    }
    default:
      await ctx.reply(
        "🤔 I didn't quite catch that. I can answer:\n" +
          "• \"what's unbilled\" / \"who owes me\" / \"what needs me today\"\n" +
          "• \"revenue this week\" / \"driver report for <name>\"\n" +
          "• \"driver list\" / \"show my loads\" / \"broker list\"\n" +
          "• \"mark load 4412 delivered\" / \"what did load 4412 make\"\n" +
          "Or /help for commands."
      );
  }
}

async function updateStatus(ctx: OrgContext, intent: Intent): Promise<void> {
  const orgId = ctx.orgId;
  const newStatus = intent.new_status;
  let loadId = intent.load_id;
  // The LLM sometimes emits the literal string "null"/"none".
  if (typeof loadId === "string" && ["null", "none", ""].includes(loadId.trim().toLowerCase())) {
    loadId = null;
  }

  if (!loadId) {
    await ctx.reply("⚠️ Which load? Please include the load id, e.g. 'Mark load ABC123 as Delivered'.");
    return;
  }
  if (!newStatus) {
    await ctx.reply("⚠️ What status should I set it to?");
    return;
  }

  // Normalize the LLM-extracted status to a CANONICAL value. The DB now enforces
  // Load_status_check (Pending|InTransit|Delivered|Cancelled), so a loose phrasing
  // ("in transit", "delivered.", wrong case) would otherwise throw a DB error mid-
  // bot. Map common phrasings; refuse clearly if it's not a real status.
  const canonical = canonicalLoadStatus(newStatus);
  if (!canonical) {
    await ctx.reply(`⚠️ "${newStatus}" isn't a load status I track. Use one of: Pending, In Transit, Delivered, Cancelled.`);
    return;
  }

  const isDelivered = canonical === "Delivered";
  // Resolve, mutate, and receipt under one tenant transaction. loadNumber is
  // not unique, so ambiguity is still refused before any write.
  const result = await withOrg(orgId, async (tx) => {
    const matches = await tx.load.findMany({
      where: { orgId, OR: [{ id: loadId }, { loadNumber: loadId }] },
      select: { id: true, deliveryDate: true, status: true },
    });
    if (matches.length > 1) return { kind: "ambiguous" as const, count: matches.length };
    if (matches.length === 0) return { kind: "not_found" as const };
    const target = matches[0];
    // Stamp deliveryDate on delivery only when absent, so a replay cannot move
    // the accounting day.
    const stampDeliveryDate = isDelivered && !target.deliveryDate;
    const updated = await tx.load.update({
      where: { id: target.id },
      data: { status: canonical, ...(stampDeliveryDate ? { deliveryDate: new Date() } : {}), ...(isDelivered ? DELIVERED_DELAY_CLEAR : {}) },
      select: { status: true, deliveryDate: true },
    });
    await logAction(
      systemActor(orgId, "telegram", ctx.from?.id),
      {
        action: "load.status.telegram",
        entityType: "Load",
        entityId: target.id,
        changes: {
          before: {
            status: target.status,
            deliveryDate: target.deliveryDate,
          },
          after: {
            status: updated.status,
            deliveryDate: updated.deliveryDate,
          },
        },
        route: "telegram UPDATE_STATUS",
      },
      tx
    );
    return { kind: "updated" as const, loadId: target.id };
  });

  if (result.kind === "ambiguous") {
    await ctx.reply(`⚠️ ${result.count} loads match '${loadId}'. Please use the exact load id to disambiguate.`);
    return;
  }
  if (result.kind === "not_found") {
    await ctx.reply(`❌ No load found matching '${loadId}'.`);
    return;
  }

  await ctx.reply(`✅ Load ${loadId} → ${canonical}.`);

  // On delivery, generate the invoice now (the keystone: AR needs a real
  // invoice to age against). createInvoice is idempotent + resolves by ref.
  if (isDelivered) {
    const res = await createInvoice(result.loadId, orgId, systemActor(orgId, "telegram", ctx.from?.id));
    // Success message is HTML (escaped at the source); errors are plain text.
    await ctx.reply(res.message, res.ok ? HTML : undefined);
  }
}

export async function generateReport(orgId: string, targetDriver: string | null): Promise<string> {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

  const loads = await withOrg(orgId, (tx) =>
    tx.load.findMany({
      where: {
        orgId,
        createdAt: { gte: since },
        financials: { isNot: null },
        tripLoads: { none: { removedAt: null } },
        ...(targetDriver
          ? {
              OR: [
                { driver: { name: { contains: targetDriver, mode: "insensitive" } } },
                { driverAssigned: { contains: targetDriver, mode: "insensitive" } },
              ],
            }
          : {}),
      },
      include: { financials: true, compensation: true },
    })
  );

  if (loads.length === 0) {
    const scope = targetDriver ? ` for ${esc(targetDriver)}` : "";
    return `📊 Direct-load weekly report${scope}: no direct Loads in the last 7 days.`;
  }

  const gross = loads.reduce((sum, load) => sum + (operationalMoney(load)?.gross ?? 0), 0);
  const net = loads.reduce((sum, load) => sum + (operationalMoney(load)?.net ?? 0), 0);
  const scope = targetDriver ? `\nDriver: ${esc(targetDriver)}` : "";

  return (
    `📊 <b>Direct-load weekly report</b> (last 7 days)${scope}\n` +
    `Loads: ${loads.length}\n` +
    `Gross: ${formatUSD(gross)}\n` +
    `Contribution: ${formatUSD(net)}\n` +
    `<i>Trip earnings are reported at Trip level and are not repeated here.</i>`
  );
}
