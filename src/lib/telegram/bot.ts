/**
 * grammY bot, lazily constructed. The Bot must NOT be built at module scope:
 * grammy's `new Bot("")` throws "Empty token!", and Next collects page data at
 * build time (where TELEGRAM_BOT_TOKEN is absent), which would fail the build.
 * We build it on first use instead, cached across warm serverless invocations.
 *
 * Serverless notes:
 *  - bot.init() must run once per cold start before the first handleUpdate.
 *    ensureBot() does both the construct and the init, self-healing on failure.
 *  - bot.catch logs only; the webhook route owns the HTTP 200 response.
 */
import { Bot, InlineKeyboard } from "grammy";
import { autoRetry } from "@grammyjs/auto-retry";
import { withOrg } from "@/lib/with-org";
import { allowlist } from "@/lib/telegram/allowlist";
import { appUrl, HTML } from "@/lib/telegram/format";
import { replyRichOrPlain } from "@/lib/telegram/send";
import type { OrgContext } from "@/lib/telegram/org-context";
import { handleDocument, handleVoice, handleText } from "@/lib/telegram/handlers";
import {
  unbilledRows,
  unbilledText,
  overdueRows,
  todayData,
  todayRichHtml,
  dailyDigestText,
  loadMargin,
  revenueData,
  revenueText,
  revenueRichHtml,
  driverRows,
  loadRows,
  customerRows,
} from "@/lib/telegram/reports";
import { unbilledView, overdueView, driversView, loadsView, customersView } from "@/lib/telegram/views";
import { canonicalLoadStatus } from "@/lib/telegram/intents";
import { isDigestEnabled } from "@/lib/telegram/settings";
import { invoiceEmailEnabled, statementEmailEnabled } from "@/lib/delivery-prefs";
import { createInvoice } from "@/lib/invoice";
import { formatUSD } from "@/lib/money";
import { captureError } from "@/lib/observe";
import { snoozedDueDate } from "@/lib/telegram/snooze";
import { logAction, systemActor } from "@/lib/audit";
import { assignDriver, setAuditedBotPreference } from "@/lib/telegram/bot-writes";
import { HAULSPAN_IDENTITY } from "@/brand/identity";
import { markPaidFromTelegramTx } from "@/lib/telegram/mark-paid";
import { isPaymentCutoverError } from "@/lib/payments/payment-errors";

export { assignDriver, setAuditedBotPreference } from "@/lib/telegram/bot-writes";

let botPromise: Promise<Bot<OrgContext>> | null = null;

// Tenant is resolved per-update by the allowlist middleware (P5) and read from
// ctx.orgId in every handler below — no hardcoded org. A Bot typed on
// OrgContext guarantees ctx.orgId is present in handlers (the allowlist fails
// closed before any handler when resolution fails).

/** The command menu shown in Telegram's UI (mirrors scripts/set-commands.ts). */
export const BOT_COMMANDS = [
  { command: "start", description: "Welcome + what I can do" },
  { command: "help", description: "Show the full command list" },
  { command: "today", description: "What needs you today (overdue, unbilled, stuck)" },
  { command: "unbilled", description: "Delivered loads not yet invoiced" },
  { command: "overdue", description: "Past-due invoices, with one-tap actions" },
  { command: "report", description: "Revenue this week (or say a range)" },
  { command: "margin", description: "/margin <load> — per-load profit" },
  { command: "invoice", description: "/invoice <load> — generate an invoice" },
  { command: "assign", description: "/assign <load> <driver> — set the driver" },
  { command: "drivers", description: "Driver roster (status, active loads, cut %)" },
  { command: "loads", description: "/loads [status] — load list (default: active)" },
  { command: "brokers", description: "Broker list with open receivables" },
  { command: "settings", description: "Bot preferences (daily digest on/off)" },
];

export const OWNER_BOT_HELP =
  `🤖 <b>${HAULSPAN_IDENTITY.webProductName}</b>\n\n` +
  "Send me your dispatch work and I'll keep the ledger:\n\n" +
  "📄 <b>Rate con / dispatch sheet</b> (photo or file) — I parse it and add the load.\n" +
  "💬 <b>Text</b> — natural language: \"mark load ABC123 delivered\", \"how much did I make this week\", \"what's unbilled\", \"who owes me\".\n\n" +
  "<b>Commands</b>\n" +
  "/today — what needs you today\n" +
  "/unbilled — delivered, not invoiced\n" +
  "/overdue — past-due invoices (tap to remind / mark paid)\n" +
  "/report — revenue this week\n" +
  "/margin &lt;load&gt; — per-load profit\n" +
  "/invoice &lt;load&gt; — generate an invoice\n" +
  "/assign &lt;load&gt; &lt;driver&gt; — set the driver\n" +
  "/drivers — driver roster\n" +
  "/loads [status] — load list (default: active)\n" +
  "/brokers — broker list + who owes what\n" +
  "/settings — bot preferences (daily digest on/off)";

/** Inline keyboard for an overdue invoice row: remind / mark paid / snooze 7d. */
function overdueKeyboard(loadId: string): InlineKeyboard {
  return new InlineKeyboard()
    .text("📧 Remind", `remind:${loadId}`)
    .text("✅ Mark paid", `paid:${loadId}`)
    .text("😴 Snooze 7d", `snooze:${loadId}`);
}

/** Append the open-in-app deep link to an invoice success message (T1). */
function withInvoiceLink(message: string, loadId?: string): string {
  if (!loadId) return message;
  return `${message}\n<a href="${appUrl(`/invoices/${loadId}`)}">📄 Open invoice</a>`;
}

function settingsKeyboard(
  digestOn: boolean,
  invMailOn: boolean,
  stmtMailOn: boolean
): InlineKeyboard {
  const kb = new InlineKeyboard();
  kb.text(
    digestOn ? "🔕 Turn digest off" : "🔔 Turn digest on",
    digestOn ? "digest:off" : "digest:on"
  ).row();
  kb.text(
    invMailOn ? "🔕 Invoice auto-email off" : "📧 Invoice auto-email on",
    invMailOn ? "invmail:off" : "invmail:on"
  ).row();
  kb.text(
    stmtMailOn ? "🔕 Statement auto-email off" : "📧 Statement auto-email on",
    stmtMailOn ? "stmail:off" : "stmail:on"
  );
  // NOTE: there is deliberately NO past-due-reminder ("dunning:on|off") button
  // here. It was deleted 2026-08-04 under §23 Decision 3, lever 2 — a Telegram
  // allowlist entry could flip an unattended broker-email path that the AR agent
  // knew nothing about. Broker dunning is agent-only; do not re-add this button.
  return kb;
}

/** The /settings body — all toggles, so the command and each callback edit
 *  render the SAME text (no drift). */
function settingsText(
  digestOn: boolean,
  invMailOn: boolean,
  stmtMailOn: boolean
): string {
  return (
    `⚙️ <b>Bot settings</b>\n\n` +
    `Daily digest push: <b>${digestOn ? "ON 🔔" : "OFF 🔕"}</b>\n` +
    `Invoice auto-email: <b>${invMailOn ? "ON 📧" : "OFF 🔕"}</b>\n` +
    `Statement auto-email: <b>${stmtMailOn ? "ON 📧" : "OFF 🔕"}</b>\n` +
    `<i>The digest is the morning "what needs you today" push. Invoice ` +
    `auto-email sends a freshly-generated invoice PDF to the broker; statement ` +
    `auto-email sends a finalized settlement statement PDF to the driver.</i>`
  );
}

/** Construct the owner bot (no network init — see ensureBot for that). Exported
 *  for unit tests to drive handlers via handleUpdate, mirroring buildDriverBot. */
export function buildBot(): Bot<OrgContext> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    throw new Error("TELEGRAM_BOT_TOKEN is not set — the bot cannot start.");
  }
  const bot = new Bot<OrgContext>(token);

  // Honor Telegram 429s (retry_after) + transient network errors on every API
  // call. /overdue and the cron push send up to 11 messages back-to-back — at
  // today's volume that squeaks by, but the flood limit is a cliff, not a
  // slope. maxRetryAttempts stays low: the webhook must finish fast.
  bot.api.config.use(autoRetry({ maxRetryAttempts: 2, maxDelaySeconds: 5 }));

  // Gate every update on the allowlist (fail-closed) before any handler.
  bot.use(allowlist);

  // --- Discoverability: /start, /help (without these the bot reads as dead) ---
  // This is the OWNER bot: drivers live on the dedicated driver bot (S1b), so
  // /start and /help are the plain owner welcome/help — no driver payload router.
  bot.command("start", (ctx) => ctx.reply(OWNER_BOT_HELP, HTML));
  bot.command("help", (ctx) => ctx.reply(OWNER_BOT_HELP, HTML));

  // --- Cash-flow reports (QW1, QW2, QW7, report) — scoped to ctx.orgId (P5) ---
  bot.command("today", async (ctx) => {
    const d = await withOrg(ctx.orgId, (tx) => todayData(ctx.orgId, tx));
    await replyRichOrPlain(ctx, todayRichHtml(d), dailyDigestText(d));
  });
  bot.command("unbilled", async (ctx) => {
    const rows = await withOrg(ctx.orgId, (tx) => unbilledRows(ctx.orgId, tx));
    if (rows.length === 0) return ctx.reply(unbilledText(rows), HTML);
    const v = unbilledView(rows);
    await replyRichOrPlain(ctx, v.richHtml, v.plainText, v.keyboard);
  });
  bot.command("report", async (ctx) => {
    const arg = ctx.match?.trim().toLowerCase().replace(/\s+/g, "_") || "this_week";
    const d = await withOrg(ctx.orgId, (tx) => revenueData(ctx.orgId, { keyword: arg }, tx));
    if (d.count === 0) return ctx.reply(revenueText(d), HTML);
    await replyRichOrPlain(ctx, revenueRichHtml(d), revenueText(d));
  });
  bot.command("margin", async (ctx) => {
    const ref = ctx.match?.trim();
    if (!ref) return ctx.reply("Usage: /margin <load id or number>");
    await ctx.reply(await withOrg(ctx.orgId, (tx) => loadMargin(ref, ctx.orgId, tx)), HTML);
  });

  // --- Overdue with one-tap actions (QW3) ---
  bot.command("overdue", async (ctx) => {
    const rows = await withOrg(ctx.orgId, (tx) => overdueRows(ctx.orgId, tx));
    if (rows.length === 0) return ctx.reply("✅ No overdue invoices.");
    const v = overdueView(rows);
    await replyRichOrPlain(ctx, v.richHtml, v.plainText, v.keyboard);
    // One actionable card per overdue row (cap at 10 to avoid flooding).
    for (const r of rows.slice(0, 10)) {
      await ctx.reply(
        `🔴 ${r.daysLate}d late — ${r.customerName}: load ${r.loadRef} (${formatUSD(r.grossRate)})`,
        { reply_markup: overdueKeyboard(r.loadId) }
      );
    }
  });

  // --- Invoicing keystone (QW6) ---
  bot.command("invoice", async (ctx) => {
    const ref = ctx.match?.trim();
    if (!ref) return ctx.reply("Usage: /invoice <load id or number>");
    // P1 audit-trail: attribute the allocation to the Telegram user who ran it
    // (id only, never token/message content — systemActor enforces the shape).
    const res = await createInvoice(ref, ctx.orgId, systemActor(ctx.orgId, "telegram", ctx.from?.id));
    // Success message is HTML-formatted (escaped at the source in invoice.ts);
    // error messages are plain text (also shown by the web UI) — send unformatted.
    await ctx.reply(res.ok ? withInvoiceLink(res.message, res.loadId) : res.message, res.ok ? HTML : undefined);
  });

  // --- Entity lists (T1b): /drivers /loads /brokers ---
  bot.command("drivers", async (ctx) => {
    const rows = await withOrg(ctx.orgId, (tx) => driverRows(ctx.orgId, tx));
    const v = driversView(rows);
    await replyRichOrPlain(ctx, v.richHtml, v.plainText, v.keyboard);
  });
  bot.command("loads", async (ctx) => {
    const arg = ctx.match?.trim();
    const canonical = arg ? canonicalLoadStatus(arg) : null;
    if (arg && !canonical) {
      return void (await ctx.reply("Usage: /loads [pending|intransit|delivered|cancelled] — no filter shows active loads."));
    }
    const rows = await withOrg(ctx.orgId, (tx) => loadRows(ctx.orgId, canonical, tx));
    const v = loadsView(rows, canonical ?? "active", canonical ?? "ws");
    await replyRichOrPlain(ctx, v.richHtml, v.plainText, v.keyboard);
  });
  bot.command("brokers", async (ctx) => {
    const rows = await withOrg(ctx.orgId, (tx) => customerRows(ctx.orgId, tx));
    const v = customersView(rows);
    await replyRichOrPlain(ctx, v.richHtml, v.plainText, v.keyboard);
  });

  // --- Bot preferences (T1) ---
  bot.command("settings", async (ctx) => {
    const [digestOn, invMailOn, stmtMailOn] = await Promise.all([
      isDigestEnabled(ctx.orgId),
      invoiceEmailEnabled(ctx.orgId),
      statementEmailEnabled(ctx.orgId),
    ]);
    await ctx.reply(settingsText(digestOn, invMailOn, stmtMailOn), {
      ...HTML,
      reply_markup: settingsKeyboard(digestOn, invMailOn, stmtMailOn),
    });
  });

  // --- Driver-assignment plumbing (sets Load.driverId; fixes per-driver=0) ---
  bot.command("assign", async (ctx) => {
    const parts = ctx.match?.trim().split(/\s+/) ?? [];
    if (parts.length < 2) return ctx.reply("Usage: /assign <load id or number> <driver name>");
    const [loadRef, ...nameParts] = parts;
    const name = nameParts.join(" ");
    await assignDriver(ctx, ctx.orgId, loadRef, name, ctx.from?.id);
  });

  // --- Inline-button callbacks for the overdue card (QW3) ---
  // IMPORTANT (serverless): answer the callback query INLINE, never deferred —
  // a deferred answerCallbackQuery is dropped when the function returns
  // (cl-assist learning), leaving the user's tap spinning.
  bot.callbackQuery(/^paid:(.+)$/, async (ctx) => {
    const loadId = ctx.match![1];
    let count: Awaited<ReturnType<typeof markPaidFromTelegramTx>>;
    try {
      count = await withOrg(ctx.orgId, (tx) =>
        markPaidFromTelegramTx(tx, ctx.orgId, loadId, ctx.callbackQuery.id, ctx.from?.id)
      );
    } catch (error) {
      if (!isPaymentCutoverError(error)) throw error;
      await ctx.answerCallbackQuery({ text: "Payments are briefly paused — retry in 30 seconds." });
      await ctx.editMessageText(
        `⏳ Payment recording is briefly paused for a ledger update. Load ${loadId} was not changed; retry in 30 seconds.`,
      );
      return;
    }
    if (count.updated === 0) {
      if (count.alreadyPaid) {
        await ctx.answerCallbackQuery({ text: "Already marked paid ✅" });
        await ctx.editMessageText(`✅ Load ${loadId} was already marked paid — no change.`);
        return;
      }
      if (count.missingAmount) {
        await ctx.answerCallbackQuery({ text: "Amount required" });
        await ctx.editMessageText(`⚠️ Load ${loadId} has no positive invoice amount — use the payment dialog.`);
        return;
      }
      await ctx.answerCallbackQuery({ text: "⚠️ That load no longer exists (or was removed) — nothing changed." });
      await ctx.editMessageText(`⚠️ Load ${loadId} not found — no changes made.`);
      return;
    }
    await ctx.answerCallbackQuery({ text: "Marked paid ✅" });
    await ctx.editMessageText(`✅ Marked paid — load ${loadId}.`);
  });
  bot.callbackQuery(/^snooze:(.+)$/, async (ctx) => {
    const loadId = ctx.match![1];
    // Anchor on "today" (snoozedDueDate), NOT the mutable stored dueDate — a
    // Telegram callback re-delivery or double-tap must not stack +7d again.
    // The tx stays DB-only (no network) so it can't block on Telegram I/O.
    //
    // P0-4 replay review (audit §2): snooze needs NO not-already-X predicate,
    // unlike paid:. It writes an ABSOLUTE value (today + 7d), not a mutation
    // relative to the stored value, so a double-tap / re-delivery on the same day
    // is naturally idempotent — it re-writes the identical dueDate. There is no
    // payment-date field to corrupt here (dueDate is a reminder anchor, freely
    // re-settable), so a second tap is a harmless no-op by construction (C-7 met
    // by the absolute-write design, not a WHERE guard).
    const due = snoozedDueDate(new Date());
    const { count } = await withOrg(ctx.orgId, async (tx) => {
      const res = await tx.financials.updateMany({ where: { loadId, orgId: ctx.orgId }, data: { dueDate: due } });
      // P1 audit-trail: log the snooze INSIDE this tx (RLS-governed), attributed
      // to the Telegram user (id only), ONLY when a row actually moved (count>0)
      // — the not-found path answers below without logging. fail-open.
      if (res.count > 0) {
        await logAction(
          systemActor(ctx.orgId, "telegram", ctx.from?.id),
          {
            action: "financials.snooze.bot",
            entityType: "Financials",
            entityId: loadId,
            changes: { after: { dueDate: due } },
            route: "telegram snooze:",
          },
          tx
        );
      }
      return res;
    });
    if (count === 0) {
      await ctx.answerCallbackQuery({ text: "⚠️ That load no longer exists (or was removed) — nothing changed." });
      await ctx.editMessageText(`⚠️ Load ${loadId} not found — no changes made.`);
      return;
    }
    await ctx.answerCallbackQuery({ text: "Snoozed 7 days 😴" });
    await ctx.editMessageText(`😴 Snoozed 7d — load ${loadId} now due ${due.toISOString().slice(0, 10)}.`);
  });
  bot.callbackQuery(/^remind:(.+)$/, async (ctx) => {
    // No broker email column yet — acknowledge and leave the follow-up to the
    // dispatcher (matches the cron's internal-digest design).
    await ctx.answerCallbackQuery({ text: "Flagged for follow-up 📧" });
  });

  // --- T1: invoice-from-unbilled-row. createInvoice's atomic claim makes a
  // double-tap or callback re-delivery return "Already invoiced" (C-7). ---
  bot.callbackQuery(/^inv:(.+)$/, async (ctx) => {
    const res = await createInvoice(ctx.match![1], ctx.orgId, systemActor(ctx.orgId, "telegram", ctx.from?.id));
    await ctx.answerCallbackQuery({ text: res.ok ? (res.created ? "Invoiced 🧾" : "Already invoiced") : "Failed — see chat" });
    await ctx.reply(res.ok ? withInvoiceLink(res.message, res.loadId) : res.message, res.ok ? HTML : undefined);
  });

  // --- T1: table pagination. Data is refetched per tap, so a page can shift
  // if loads changed since the last message — fresh truth beats a stale snapshot. ---
  bot.callbackQuery(/^unbp:(\d+)$/, async (ctx) => {
    const offset = Number(ctx.match![1]);
    const rows = await withOrg(ctx.orgId, (tx) => unbilledRows(ctx.orgId, tx));
    await ctx.answerCallbackQuery();
    if (offset >= rows.length) return void (await ctx.reply("✅ Nothing further — the list shrank since that message."));
    const v = unbilledView(rows, offset);
    await replyRichOrPlain(ctx, v.richHtml, v.plainText, v.keyboard);
  });
  bot.callbackQuery(/^ovdp:(\d+)$/, async (ctx) => {
    const offset = Number(ctx.match![1]);
    const rows = await withOrg(ctx.orgId, (tx) => overdueRows(ctx.orgId, tx));
    await ctx.answerCallbackQuery();
    if (offset >= rows.length) return void (await ctx.reply("✅ Nothing further — the list shrank since that message."));
    const v = overdueView(rows, offset);
    await replyRichOrPlain(ctx, v.richHtml, v.plainText, v.keyboard);
  });

  // --- T1b: entity-list pagination (same refetch-per-tap contract as unbp/ovdp) ---
  bot.callbackQuery(/^drvp:(\d+)$/, async (ctx) => {
    const offset = Number(ctx.match![1]);
    const rows = await withOrg(ctx.orgId, (tx) => driverRows(ctx.orgId, tx));
    await ctx.answerCallbackQuery();
    if (offset >= rows.length) return void (await ctx.reply("✅ Nothing further — the list shrank since that message."));
    const v = driversView(rows, offset);
    await replyRichOrPlain(ctx, v.richHtml, v.plainText, v.keyboard);
  });
  bot.callbackQuery(/^cusp:(\d+)$/, async (ctx) => {
    const offset = Number(ctx.match![1]);
    const rows = await withOrg(ctx.orgId, (tx) => customerRows(ctx.orgId, tx));
    await ctx.answerCallbackQuery();
    if (offset >= rows.length) return void (await ctx.reply("✅ Nothing further — the list shrank since that message."));
    const v = customersView(rows, offset);
    await replyRichOrPlain(ctx, v.richHtml, v.plainText, v.keyboard);
  });
  bot.callbackQuery(/^ldp:([A-Za-z]+):(\d+)$/, async (ctx) => {
    const statusKey = ctx.match![1];
    const offset = Number(ctx.match![2]);
    const canonical = statusKey === "ws" ? null : canonicalLoadStatus(statusKey);
    const rows = await withOrg(ctx.orgId, (tx) => loadRows(ctx.orgId, canonical, tx));
    await ctx.answerCallbackQuery();
    if (offset >= rows.length) return void (await ctx.reply("✅ Nothing further — the list shrank since that message."));
    const v = loadsView(rows, canonical ?? "active", canonical ?? "ws", offset);
    await replyRichOrPlain(ctx, v.richHtml, v.plainText, v.keyboard);
  });

  // --- T1: settings toggles ---
  bot.callbackQuery(/^digest:(on|off)$/, async (ctx) => {
    const on = ctx.match![1] === "on";
    await setAuditedBotPreference({
      orgId: ctx.orgId,
      telegramUserId: ctx.from?.id,
      key: "digest",
      enabled: on,
    });
    await ctx.answerCallbackQuery({ text: on ? "Digest on 🔔" : "Digest off 🔕" });
    // Re-read the OTHER toggles so the edited keyboard/body shows all truthfully.
    const [invMailOn, stmtMailOn] = await Promise.all([
      invoiceEmailEnabled(ctx.orgId),
      statementEmailEnabled(ctx.orgId),
    ]);
    await ctx.editMessageText(settingsText(on, invMailOn, stmtMailOn), {
      ...HTML,
      reply_markup: settingsKeyboard(on, invMailOn, stmtMailOn),
    });
  });

  // Invoice auto-email toggle (Phase 1a delivery gap) — mirrors the digest toggle.
  bot.callbackQuery(/^invmail:(on|off)$/, async (ctx) => {
    const on = ctx.match![1] === "on";
    await setAuditedBotPreference({
      orgId: ctx.orgId,
      telegramUserId: ctx.from?.id,
      key: "invoiceEmail",
      enabled: on,
    });
    await ctx.answerCallbackQuery({ text: on ? "Invoice auto-email on 📧" : "Invoice auto-email off 🔕" });
    const [digestOn, stmtMailOn] = await Promise.all([
      isDigestEnabled(ctx.orgId),
      statementEmailEnabled(ctx.orgId),
    ]);
    await ctx.editMessageText(settingsText(digestOn, on, stmtMailOn), {
      ...HTML,
      reply_markup: settingsKeyboard(digestOn, on, stmtMailOn),
    });
  });

  // Statement auto-email toggle (Phase 1a delivery gap) — mirrors the invmail toggle.
  bot.callbackQuery(/^stmail:(on|off)$/, async (ctx) => {
    const on = ctx.match![1] === "on";
    await setAuditedBotPreference({
      orgId: ctx.orgId,
      telegramUserId: ctx.from?.id,
      key: "statementEmail",
      enabled: on,
    });
    await ctx.answerCallbackQuery({ text: on ? "Statement auto-email on 📧" : "Statement auto-email off 🔕" });
    const [digestOn, invMailOn] = await Promise.all([
      isDigestEnabled(ctx.orgId),
      invoiceEmailEnabled(ctx.orgId),
    ]);
    await ctx.editMessageText(settingsText(digestOn, invMailOn, on), {
      ...HTML,
      reply_markup: settingsKeyboard(digestOn, invMailOn, on),
    });
  });

  // The `dunning:(on|off)` callback that used to live here was DELETED 2026-08-04
  // (§23 Decision 3, lever 2, signed "delete outright"). It let anyone in
  // ALLOWED_TELEGRAM_IDS turn on an unattended broker-email loop with no ladder,
  // cap, cooldown, or recipient-trust check, from a surface that never consults
  // UserOrganization. Broker dunning is AR-agent-only. Do not re-add it.

  // --- Stage 4 REMOVED (R11): AR-agent approve/dismiss from the daily digest ---
  //
  // `agentact:*` called `decideAgentAction`, which is deleted. NOT repointed at
  // `executeInboxAction`, for the same reason the block above never re-adds the
  // broker-email loop: the executor re-reads the LIVE membership row inside the
  // effect transaction (§5.1), and a Telegram callback carries a chat id, not a
  // session — mapping one to "may approve a $4,200 booking" is a credential
  // decision, not a transport one (C-6). The digest still REPORTS the waiting
  // decisions and their dollars (`telegram/agent-digest.ts`).
  //
  // THE OLD BUTTONS SURVIVE IN CHAT HISTORY: Telegram keeps an inline keyboard
  // alive forever, so with no handler a tap spins to a timeout and the owner
  // cannot tell "retired" from "the bot is down". Answer it explicitly.
  // Registered AFTER every real handler, so it catches only what none claimed.
  bot.callbackQuery(/^agentact:/, async (ctx) => {
    await ctx.answerCallbackQuery({
      text: "This action moved to /inbox — open the web app to decide it.",
      show_alert: true,
    });
  });

  // --- Free-form: documents, voice, text intents (existing) ---
  bot.on(["message:document", "message:photo"], handleDocument);
  bot.on("message:voice", handleVoice);
  bot.on("message:text", handleText);
  bot.catch((err) => {
    captureError(err.error, {
      scope: "telegram.handler",
      extra: { update_id: err.ctx?.update?.update_id, from: err.ctx?.from?.id },
    });
  });

  return bot;
}

/**
 * Get the initialized bot. Constructs + inits once per (cold) container.
 * Self-healing: on failure the cache is cleared so the next call retries rather
 * than caching a rejected promise and failing forever on a warm container.
 */
export function ensureBot(): Promise<Bot<OrgContext>> {
  if (!botPromise) {
    botPromise = (async () => {
      const bot = buildBot();
      await bot.init();
      return bot;
    })().catch((e) => {
      botPromise = null;
      throw e;
    });
  }
  return botPromise;
}
