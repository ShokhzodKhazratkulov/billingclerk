/**
 * Driver-bot DM helper (S1b) — "Send to driver on Telegram" plumbing.
 *
 * sendDriverInspectionRequest DMs a linked driver a message with a button that
 * opens the Mini App on a specific load's inspection. S5's org-side drawer route
 * calls this after verifying the driver is connected; this module owns ONLY the
 * bot-send mechanics (not the route, not the connection check).
 *
 * DEEP-LINK MECHANICS (important — the reason for two button shapes):
 *  - A Telegram `web_app` inline button IGNORES any `startapp`/deep param: the
 *    TMA reads start_param ONLY from a t.me direct-link Mini App
 *    (`t.me/<bot>/<shortname>?startapp=<param>` → initDataUnsafe.start_param).
 *  - So when TELEGRAM_APP_SHORTNAME is set, we send a `url` button to that
 *    direct link with `startapp=load_<id>` — the TMA opens straight to the load.
 *  - When the short name is UNSET (v1 may not have registered one), there is no
 *    direct-link form, so we fall back to a `web_app` button to /tma (no deep
 *    param — lands on My Loads) and put the load number in the message text so
 *    the driver knows which load to pick.
 *
 * The driver-bot token is never logged. Uses ensureDriverBot()'s api.sendMessage
 * (autoRetry-wrapped). Throws on a hard send failure so the caller (S5 route)
 * can surface an error toast; a swallowed failure would silently drop the DM.
 */
import { InlineKeyboard, InputFile } from "grammy";
import { ensureDriverBot } from "@/lib/telegram/driver-bot";
import { appUrl, HTML, esc } from "@/lib/telegram/format";

/** Inspection phase for the request (pickup vs delivery). */
export type InspectionPhase = "pickup" | "delivery";

export interface DriverInspectionRequest {
  loadId: string;
  loadNumber?: string | null;
  phase: InspectionPhase;
  /** Short human vehicle line for the message body (e.g. "2021 Honda Civic"). */
  vehicleInfo?: string | null;
}

/** Direct-link Mini App URL with a startapp deep param (only when a short name
 *  is configured). Returns null when TELEGRAM_APP_SHORTNAME/username is unset.
 *  The Mini App is hosted on the DRIVER bot, so the direct link targets
 *  TELEGRAM_DRIVER_BOT_USERNAME (@drivercopilot_bot). */
function directLinkUrl(startParam: string): string | null {
  const username = process.env.TELEGRAM_DRIVER_BOT_USERNAME;
  const shortName = process.env.TELEGRAM_APP_SHORTNAME;
  if (!username || !shortName) return null;
  return `https://t.me/${username}/${shortName}?startapp=${encodeURIComponent(startParam)}`;
}

/**
 * DM the driver at `telegramId` an inspection request for a load, with a button
 * that opens the Mini App (deep-linked to the load when a short name is set).
 *
 * @throws if the Telegram send fails (e.g. the driver blocked the bot). The
 *         caller decides how to surface it (S5: error toast).
 */
export async function sendDriverInspectionRequest(
  telegramId: string,
  req: DriverInspectionRequest
): Promise<void> {
  const bot = await ensureDriverBot();

  const loadLabel = req.loadNumber ?? req.loadId;
  const phaseLabel = req.phase === "pickup" ? "pickup" : "delivery";
  const vehicleLine = req.vehicleInfo ? `\n🚗 ${esc(req.vehicleInfo)}` : "";

  const startParam = `load_${req.loadId}`;
  const directUrl = directLinkUrl(startParam);

  let keyboard: InlineKeyboard;
  if (directUrl) {
    // Direct-link Mini App: a `url` button carries the startapp deep param, so
    // the TMA opens straight to this load's inspection.
    keyboard = new InlineKeyboard().url(`Start ${phaseLabel} inspection`, directUrl);
  } else {
    // No short name → web_app button to /tma (ignores deep params → lands on My
    // Loads). The load number in the body tells the driver which load to open.
    keyboard = new InlineKeyboard().webApp(`Start ${phaseLabel} inspection`, appUrl("/tma"));
  }

  const text =
    `📋 <b>${esc(phaseLabel)} inspection requested</b>\n` +
    `Load <b>${esc(loadLabel)}</b>${vehicleLine}\n\n` +
    (directUrl
      ? `Tap below to start the ${esc(phaseLabel)} inspection.`
      : `Open your app and start the ${esc(phaseLabel)} inspection for load <b>${esc(loadLabel)}</b>.`);

  await bot.api.sendMessage(Number(telegramId), text, {
    ...HTML,
    reply_markup: keyboard,
  });
}

export interface DriverLoadAssignedMsg {
  loadId: string;
  loadNumber?: string | null;
  vehicleInfo?: string | null;
  origin?: string | null;
  destination?: string | null;
  /** Pre-formatted display date (route formats; this module only renders). */
  pickupDateLabel?: string | null;
}

/**
 * DM the driver that a load was assigned (or reassigned) to them, with a
 * button that opens the Mini App (deep-linked to the load when a short name is
 * configured — same mechanics as the inspection request above).
 *
 * @throws on a hard Telegram send failure — the CALLER decides whether that
 *         surfaces (the loads route swallows it: an assignment save must never
 *         fail because a DM did).
 */
export async function sendDriverLoadAssigned(
  telegramId: string,
  msg: DriverLoadAssignedMsg
): Promise<void> {
  const bot = await ensureDriverBot();

  const loadLabel = msg.loadNumber ?? msg.loadId;
  const startParam = `load_${msg.loadId}`;
  const directUrl = directLinkUrl(startParam);

  const keyboard = directUrl
    ? new InlineKeyboard().url("Open load", directUrl)
    : new InlineKeyboard().webApp("Open your loads", appUrl("/tma"));

  const lines = [
    `🚚 <b>New load assigned</b>`,
    `Load <b>${esc(loadLabel)}</b>`,
    ...(msg.vehicleInfo ? [`🚗 ${esc(msg.vehicleInfo)}`] : []),
    ...(msg.origin && msg.destination ? [`📍 ${esc(msg.origin)} → ${esc(msg.destination)}`] : []),
    ...(msg.pickupDateLabel ? [`📅 Pickup ${esc(msg.pickupDateLabel)}`] : []),
  ];

  await bot.api.sendMessage(Number(telegramId), lines.join("\n"), {
    ...HTML,
    reply_markup: keyboard,
  });
}

export async function sendDriverStatementPdf(
  telegramId: string,
  pdf: Buffer,
  filename: string,
  caption: string
): Promise<void> {
  const bot = await ensureDriverBot();
  await bot.api.sendDocument(Number(telegramId), new InputFile(pdf, filename), {
    caption,
    protect_content: true,
  });
}
