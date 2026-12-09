import { describe, it, expect } from "vitest";
import crypto from "node:crypto";
import { parseAndValidateInitData, INIT_DATA_MAX_AGE_SECONDS } from "./init-data";

/**
 * Telegram initData validation vectors, hand-built the same way a real client
 * signs (core.telegram.org/bots/webapps#validating-data):
 *   secret_key       = HMAC_SHA256(key="WebAppData", message=bot_token)
 *   data_check_string = sorted `key=value` lines minus `hash`, joined by "\n"
 *   hash             = hex(HMAC_SHA256(key=secret_key, message=data_check_string))
 * We compute the expected hash locally against a FAKE bot token, then assert the
 * module accepts a good payload and rejects each tamper/staleness/shape class.
 */
const FAKE_TOKEN = "123456:FAKE-BOT-TOKEN-do-not-use";

/** Sign a field map exactly as a real client would, returning the raw query string. */
function signInitData(fields: Record<string, string>, token: string): string {
  const dataCheckString = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join("\n");
  const secretKey = crypto.createHmac("sha256", "WebAppData").update(token).digest();
  const hash = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  const params = new URLSearchParams({ ...fields, hash });
  return params.toString();
}

/** A recent auth_date (now, in unix seconds). */
function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

/** Build a valid field map for a given user + auth_date. */
function goodFields(overrides: Partial<Record<string, string>> = {}): Record<string, string> {
  return {
    auth_date: String(nowSec()),
    query_id: "AAExampleQueryId",
    user: JSON.stringify({ id: 987654321, first_name: "Test", username: "testdriver" }),
    ...overrides,
  };
}

describe("parseAndValidateInitData", () => {
  it("accepts a validly-signed, fresh payload and returns the identity", () => {
    const raw = signInitData(goodFields(), FAKE_TOKEN);
    const res = parseAndValidateInitData(raw, FAKE_TOKEN);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.telegramId).toBe("987654321");
      expect(res.user.id).toBe("987654321");
      expect(res.user.first_name).toBe("Test");
      expect(res.user.username).toBe("testdriver");
      expect(res.authDate).toBeInstanceOf(Date);
    }
  });

  it("extracts start_param when present", () => {
    const raw = signInitData(goodFields({ start_param: "load_abc123" }), FAKE_TOKEN);
    const res = parseAndValidateInitData(raw, FAKE_TOKEN);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.startParam).toBe("load_abc123");
  });

  it("rejects a tampered field (hash no longer covers the payload) → bad_hash", () => {
    const raw = signInitData(goodFields(), FAKE_TOKEN);
    // Flip the user id AFTER signing — the hash is now stale.
    const params = new URLSearchParams(raw);
    params.set("user", JSON.stringify({ id: 111, first_name: "Attacker" }));
    const res = parseAndValidateInitData(params.toString(), FAKE_TOKEN);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("bad_hash");
  });

  it("rejects a payload signed with a DIFFERENT bot token → bad_hash", () => {
    const raw = signInitData(goodFields(), "999999:SOME-OTHER-TOKEN");
    const res = parseAndValidateInitData(raw, FAKE_TOKEN);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("bad_hash");
  });

  it("rejects a stale auth_date (older than the window) → expired", () => {
    const stale = String(nowSec() - (INIT_DATA_MAX_AGE_SECONDS + 60));
    const raw = signInitData(goodFields({ auth_date: stale }), FAKE_TOKEN);
    const res = parseAndValidateInitData(raw, FAKE_TOKEN);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("expired");
  });

  it("rejects a far-FUTURE auth_date (clock-skew forgery) → expired", () => {
    const future = String(nowSec() + (INIT_DATA_MAX_AGE_SECONDS + 60));
    const raw = signInitData(goodFields({ auth_date: future }), FAKE_TOKEN);
    const res = parseAndValidateInitData(raw, FAKE_TOKEN);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("expired");
  });

  it("honors an injected clock so freshness is deterministic", () => {
    const AUTH_SEC = 1_000_000_000;
    const fields = goodFields({ auth_date: String(AUTH_SEC) });
    const raw = signInitData(fields, FAKE_TOKEN);
    // now = auth_date + 10s → fresh (nowMs is milliseconds; auth_date is seconds)
    let res = parseAndValidateInitData(raw, FAKE_TOKEN, INIT_DATA_MAX_AGE_SECONDS, (AUTH_SEC + 10) * 1000);
    expect(res.ok).toBe(true);
    // now = auth_date + (window + 1)s → expired
    res = parseAndValidateInitData(
      raw,
      FAKE_TOKEN,
      INIT_DATA_MAX_AGE_SECONDS,
      (AUTH_SEC + INIT_DATA_MAX_AGE_SECONDS + 1) * 1000
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("expired");
  });

  it("rejects a missing hash → malformed", () => {
    const fields = goodFields();
    // Build a query string WITHOUT a hash field.
    const raw = new URLSearchParams(fields).toString();
    const res = parseAndValidateInitData(raw, FAKE_TOKEN);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("malformed");
  });

  it("rejects a missing user field → malformed", () => {
    const { user: _omit, ...noUser } = goodFields();
    void _omit;
    const raw = signInitData(noUser, FAKE_TOKEN);
    const res = parseAndValidateInitData(raw, FAKE_TOKEN);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("malformed");
  });

  it("rejects unparseable user JSON (hash valid, body garbage) → malformed", () => {
    // Sign with a non-JSON user value so the hash passes but JSON.parse throws.
    const raw = signInitData(goodFields({ user: "not-json{" }), FAKE_TOKEN);
    const res = parseAndValidateInitData(raw, FAKE_TOKEN);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("malformed");
  });

  it("rejects a user object with no id → malformed", () => {
    const raw = signInitData(goodFields({ user: JSON.stringify({ first_name: "NoId" }) }), FAKE_TOKEN);
    const res = parseAndValidateInitData(raw, FAKE_TOKEN);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("malformed");
  });

  it("rejects empty raw or empty bot token → malformed", () => {
    expect(parseAndValidateInitData("", FAKE_TOKEN).ok).toBe(false);
    const raw = signInitData(goodFields(), FAKE_TOKEN);
    const res = parseAndValidateInitData(raw, "");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("malformed");
  });

  it("accepts a string user id (Telegram may serialize as string) and stringifies numeric ids", () => {
    const raw = signInitData(goodFields({ user: JSON.stringify({ id: "55555" }) }), FAKE_TOKEN);
    const res = parseAndValidateInitData(raw, FAKE_TOKEN);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.telegramId).toBe("55555");
  });
});
