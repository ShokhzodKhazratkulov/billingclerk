/**
 * Telegram Mini App (TMA) `initData` validation (Driver TMA, S2).
 *
 * initData is the signed query string the Telegram client hands to the WebApp
 * on launch (Telegram.WebApp.initData). It is the ONLY trustworthy identity the
 * TMA has — `initDataUnsafe` is explicitly NOT to be trusted (a caller can forge
 * it). Every /api/tma/* request must re-validate the raw initData server-side
 * (no session cache), which is what require-tma.ts does with this module.
 *
 * Validation algorithm (core.telegram.org/bots/webapps#validating-data):
 *   secret_key       = HMAC_SHA256(key="WebAppData", message=bot_token)
 *   data_check_string = every received field EXCEPT `hash`, each as `key=<value>`,
 *                       sorted alphabetically by key, joined by "\n"
 *   valid  ⟺  hex(HMAC_SHA256(key=secret_key, message=data_check_string)) === hash
 * Plus a freshness check: auth_date must be within `maxAgeSeconds` of now (replay
 * caution). The hash compare is TIMING-SAFE (safeEqual) so a byte-by-byte forge
 * can't be timed out.
 *
 * ⚠️ KEY/MESSAGE ORDER. Telegram's HMAC is keyed on the LITERAL string
 * "WebAppData" with the bot token as the MESSAGE for the secret-key derivation,
 * then keyed on that derived secret with the data-check-string as the message for
 * the final hash. Getting either order backwards validates nothing. This differs
 * from the Login Widget (which keys the secret on sha256(bot_token)).
 *
 * PURE + TESTABLE: no I/O, no db. `now` is injectable so unit tests pin freshness
 * with hand-built vectors (init-data.test.ts computes the expected hash the same
 * way a real client would, against a fake bot token).
 *
 * PRIVACY: this module never logs. The raw initData carries the user object and
 * the hash — the caller (require-tma) must likewise never log it.
 */
import crypto from "node:crypto";
import { safeEqual } from "@/lib/timing-safe";

/** Default freshness window — reject initData older than one hour. */
export const INIT_DATA_MAX_AGE_SECONDS = 3600;

/** The subset of the Telegram `user` object we rely on. Telegram guarantees
 *  `id`; the rest are optional and only used for display/labels. */
export interface TelegramInitUser {
  id: string; // stringified — TelegramUser.telegramId is a String @unique
  first_name?: string;
  username?: string;
}

/** Discriminated validation result. `reason` is for the CALLER's own branching
 *  only — it is NEVER surfaced to the client (require-tma returns a uniform 401
 *  so a forger learns nothing about which check failed). */
export type InitDataResult =
  | {
      ok: true;
      telegramId: string;
      user: TelegramInitUser;
      startParam?: string;
      authDate: Date;
    }
  | { ok: false; reason: "malformed" | "bad_hash" | "expired" };

/**
 * Parse and validate a raw Telegram initData query string.
 *
 * @param raw            the raw `Telegram.WebApp.initData` string (URL query form)
 * @param botToken       the bot's token (process.env.TELEGRAM_BOT_TOKEN)
 * @param maxAgeSeconds  freshness window; auth_date older than this → expired
 * @param nowMs          injectable clock (defaults to Date.now) for tests
 */
export function parseAndValidateInitData(
  raw: string,
  botToken: string,
  maxAgeSeconds: number = INIT_DATA_MAX_AGE_SECONDS,
  nowMs: number = Date.now()
): InitDataResult {
  if (!raw || !botToken) return { ok: false, reason: "malformed" };

  // URLSearchParams performs the percent-decoding; each field's value is then the
  // decoded form the client signed (Telegram signs the DECODED values).
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(raw);
  } catch {
    return { ok: false, reason: "malformed" };
  }

  const hash = params.get("hash");
  const authDateRaw = params.get("auth_date");
  const userRaw = params.get("user");
  // hash + auth_date + user are all mandatory. A missing one is malformed, never
  // "bad_hash" (we can't even build the check string meaningfully without them).
  if (!hash || !authDateRaw || !userRaw) return { ok: false, reason: "malformed" };

  // data_check_string: EVERY field except `hash`, `key=value` per line, sorted by
  // key. `signature` (present on newer clients) is NOT excluded — Telegram's spec
  // excludes only `hash`; including every other received field is what makes the
  // HMAC cover the whole payload.
  const pairs: string[] = [];
  for (const [key, value] of params.entries()) {
    if (key === "hash") continue;
    pairs.push(`${key}=${value}`);
  }
  pairs.sort();
  const dataCheckString = pairs.join("\n");

  // secret_key = HMAC_SHA256(key="WebAppData", message=bot_token).
  const secretKey = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  // final = HMAC_SHA256(key=secret_key, message=data_check_string), hex.
  const computed = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");

  if (!safeEqual(computed, hash)) return { ok: false, reason: "bad_hash" };

  // auth_date is unix seconds. A non-numeric value is malformed (though the hash
  // already passed, a garbage auth_date shouldn't be trusted as a timestamp).
  const authDateSec = Number(authDateRaw);
  if (!Number.isFinite(authDateSec)) return { ok: false, reason: "malformed" };
  const ageSeconds = nowMs / 1000 - authDateSec;
  // Reject stale AND far-future (clock-skew forgery) auth dates. A small negative
  // (client slightly ahead) is tolerated up to the same window.
  if (ageSeconds > maxAgeSeconds || ageSeconds < -maxAgeSeconds) {
    return { ok: false, reason: "expired" };
  }

  // Parse the user JSON. Malformed JSON or a missing id → malformed (the hash was
  // valid, but without a resolvable telegramId there is no identity to return).
  let userObj: unknown;
  try {
    userObj = JSON.parse(userRaw);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (userObj === null || typeof userObj !== "object") return { ok: false, reason: "malformed" };
  const u = userObj as Record<string, unknown>;
  if (typeof u.id !== "number" && typeof u.id !== "string") {
    return { ok: false, reason: "malformed" };
  }
  const telegramId = String(u.id);
  const user: TelegramInitUser = {
    id: telegramId,
    ...(typeof u.first_name === "string" ? { first_name: u.first_name } : {}),
    ...(typeof u.username === "string" ? { username: u.username } : {}),
  };

  const startParamRaw = params.get("start_param");
  return {
    ok: true,
    telegramId,
    user,
    ...(startParamRaw ? { startParam: startParamRaw } : {}),
    authDate: new Date(authDateSec * 1000),
  };
}
