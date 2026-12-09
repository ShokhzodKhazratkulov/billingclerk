"use client";

/**
 * Driver TMA (S3) — fetch → JSON wrapper for /api/tma/* calls. ZERO SERVER
 * IMPORTS (C-8). Deliberately NOT a re-export of src/lib/hooks/request-json.ts:
 * that module redirects to /login on 401, which is web-session behavior and
 * wrong here — the Mini App has no web session, and a 401 means "reopen from
 * Telegram," not "sign in again."
 *
 * initData is attached as the `x-telegram-init-data` header on EVERY call
 * (compliance: server re-validates on every request, no session cache) —
 * NEVER via localStorage/CloudStorage.
 */
import { initDataRaw } from "@/lib/tma/platform/telegram-host";

/** Thrown on 401 — the TMA-specific message ("reopen from Telegram"), distinct
 *  from a generic request failure so callers/error boundaries can special-case
 *  it (e.g. show the "Open from Telegram" screen instead of a toast). */
export class TmaAuthError extends Error {
  constructor(message = "Session expired — close and reopen the app from Telegram.") {
    super(message);
    this.name = "TmaAuthError";
  }
}

/** Thrown on 503 — the driver bot isn't configured server-side yet. */
export class TmaNotConfiguredError extends Error {
  constructor(message = "Driver app not configured yet") {
    super(message);
    this.name = "TmaNotConfiguredError";
  }
}

export async function tmaJson<T>(input: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set("x-telegram-init-data", initDataRaw());

  let res: Response;
  try {
    res = await fetch(input, { ...init, headers });
  } catch {
    throw new Error("Network error. Check your connection and try again.");
  }

  if (res.status === 401) throw new TmaAuthError();
  if (res.status === 503) throw new TmaNotConfiguredError();

  if (res.status === 429) {
    const body = await res.json().catch(() => ({}) as { error?: string });
    throw new Error(body?.error || "Too many requests — try again in a moment.");
  }

  if (!res.ok) {
    const body = await res.json().catch(() => ({}) as { error?: string });
    throw new Error(body?.error || `Request failed (${res.status})`);
  }

  return (await res.json().catch(() => ({}))) as T;
}
