"use client";

/**
 * Telegram host access — the ONLY module that reads window.Telegram.WebApp.
 *
 * Everything above this file consumes the capability interfaces in
 * `core/capabilities.ts` instead, which is what keeps the React Native port to
 * markup only. The architecture boundary test enforces that mechanically.
 *
 * ZERO SERVER IMPORTS (C-8): imported transitively by every TMA client
 * component, so it must never pull db/with-org/qbo/pg.
 *
 * initData is read ONCE into module memory and NEVER persisted — not to
 * DeviceStorage, not to SecureStorage, not to CloudStorage, not to
 * localStorage. It is a bearer credential; the request wrapper attaches it as
 * a header on every call.
 */

import { isVersionAtLeast } from "@/lib/tma/core/version";

// ── Host type surface (the subset this app uses) ─────────────────────────────

export interface TelegramThemeParams {
  bg_color?: string;
  text_color?: string;
  hint_color?: string;
  secondary_bg_color?: string;
  section_bg_color?: string;
}

export interface TelegramActionButton {
  setText(text: string): TelegramActionButton;
  onClick(cb: () => void): TelegramActionButton;
  offClick(cb: () => void): TelegramActionButton;
  show(): TelegramActionButton;
  hide(): TelegramActionButton;
  enable(): TelegramActionButton;
  disable(): TelegramActionButton;
  showProgress(leaveActive?: boolean): TelegramActionButton;
  hideProgress(): TelegramActionButton;
}

export interface TelegramBackButton {
  onClick(cb: () => void): TelegramBackButton;
  offClick(cb: () => void): TelegramBackButton;
  show(): TelegramBackButton;
  hide(): TelegramBackButton;
}

export interface TelegramHapticFeedback {
  impactOccurred(style: "light" | "medium" | "heavy" | "rigid" | "soft"): void;
  notificationOccurred(type: "error" | "success" | "warning"): void;
  selectionChanged(): void;
}

export interface TelegramLocationManager {
  isInited: boolean;
  isLocationAvailable: boolean;
  init(cb?: () => void): void;
  getLocation(
    cb: (
      data: {
        latitude: number;
        longitude: number;
        horizontal_accuracy?: number;
      } | null
    ) => void
  ): void;
}

export interface TelegramSafeAreaInset {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
}

export interface TelegramWebApp {
  version: string;
  platform: string;
  colorScheme: "light" | "dark";
  themeParams: TelegramThemeParams;
  initData: string;
  initDataUnsafe: { start_param?: string };
  viewportHeight: number;
  viewportStableHeight: number;
  isExpanded: boolean;
  isActive?: boolean;
  safeAreaInset?: TelegramSafeAreaInset;
  contentSafeAreaInset?: TelegramSafeAreaInset;
  MainButton: TelegramActionButton;
  SecondaryButton?: TelegramActionButton;
  BackButton: TelegramBackButton;
  HapticFeedback: TelegramHapticFeedback;
  LocationManager?: TelegramLocationManager;
  DeviceStorage?: TelegramAsyncStorage;
  CloudStorage?: TelegramAsyncStorage;
  ready(): void;
  expand(): void;
  close(): void;
  enableClosingConfirmation(): void;
  disableClosingConfirmation(): void;
  isVersionAtLeast(version: string): boolean;
  onEvent(event: string, cb: (payload?: unknown) => void): void;
  offEvent(event: string, cb: (payload?: unknown) => void): void;
  openLink(url: string, options?: { try_instant_view?: boolean }): void;
  showConfirm(message: string, cb: (confirmed: boolean) => void): void;
  lockOrientation?(): void;
  requestFullscreen?(): void;
  hideKeyboard?(): void;
  downloadFile?(
    params: { url: string; file_name: string },
    cb?: (accepted: boolean) => void
  ): void;
  shareMessage?(messageId: string, cb?: (sent: boolean) => void): void;
  addToHomeScreen?(): void;
  checkHomeScreenStatus?(cb: (status: string) => void): void;
}

/** Telegram's callback-style async storage (DeviceStorage 9.0 / CloudStorage
 *  6.9). Both expose the same shape, which is why the draft-storage adapter can
 *  fall back from one to the other without branching per call. */
export interface TelegramAsyncStorage {
  getItem(key: string, cb: (error: string | null, value?: string | null) => void): void;
  setItem(key: string, value: string, cb?: (error: string | null, stored?: boolean) => void): void;
  removeItem(key: string, cb?: (error: string | null, removed?: boolean) => void): void;
}

declare global {
  interface Window {
    Telegram?: { WebApp?: TelegramWebApp };
  }
}

// ── Access ───────────────────────────────────────────────────────────────────

/** Typed accessor for the global WebApp object, or null outside Telegram. */
export function getWebApp(): TelegramWebApp | null {
  if (typeof window === "undefined") return null;
  return window.Telegram?.WebApp ?? null;
}

/** True once inside an actual Telegram client (vs. a plain-browser preview). */
export function isInTelegram(): boolean {
  const app = getWebApp();
  return Boolean(app && typeof app.initData === "string" && app.initData.length > 0);
}

/**
 * Version gate for every host API above the 6.0 baseline.
 *
 * Prefers the host's own isVersionAtLeast when present, falling back to our
 * numeric comparison. The fallback is not cosmetic: it keeps gating correct if
 * the host method is missing, and our implementation compares segments
 * numerically so "7.10" correctly outranks "7.9".
 */
export function supports(minVersion: string): boolean {
  const app = getWebApp();
  if (!app) return false;
  if (typeof app.isVersionAtLeast === "function") return app.isVersionAtLeast(minVersion);
  return isVersionAtLeast(app.version ?? "", minVersion);
}

export function hostVersion(): string {
  return getWebApp()?.version ?? "";
}

export function hostPlatform(): string {
  return getWebApp()?.platform ?? "unknown";
}

// ── initData (read once, never persisted) ────────────────────────────────────

let cachedInitData: string | null = null;

/**
 * The raw initData header value for every /api/tma/* request. Cached in memory
 * once NON-EMPTY; returns "" outside Telegram.
 *
 * An empty read is NEVER cached: the afterInteractive telegram-web-app.js
 * script may not have defined window.Telegram.WebApp when the first data query
 * fires, and permanently caching that "" turned a lost 100ms race into every
 * request being sent headerless (401) for the lifetime of the page, with Retry
 * unable to recover.
 */
export function initDataRaw(): string {
  if (cachedInitData) return cachedInitData;
  const raw = getWebApp()?.initData ?? "";
  if (raw) cachedInitData = raw;
  return raw;
}

/** Test-only reset of the module-level initData cache. */
export function __resetInitDataCacheForTests(): void {
  cachedInitData = null;
}

// ── Boot ─────────────────────────────────────────────────────────────────────

let didBoot = false;

/**
 * ready() + expand(). Idempotent — safe to call repeatedly (the shell polls it
 * until the afterInteractive script has defined window.Telegram.WebApp).
 * Returns true once it has actually booted so the poller can stop.
 */
export function bootWebApp(): boolean {
  if (didBoot) return true;
  const app = getWebApp();
  if (!app) return false;
  app.ready();
  app.expand();
  didBoot = true;
  return true;
}

export function __resetBootFlagForTests(): void {
  didBoot = false;
}

// ── Event helpers ────────────────────────────────────────────────────────────

/** Subscribe to one or more host events with a single teardown. Safe to call
 *  outside Telegram (returns a no-op unsubscribe). */
export function onHostEvents(events: readonly string[], handler: () => void): () => void {
  const app = getWebApp();
  if (!app) return () => undefined;
  for (const event of events) app.onEvent(event, handler);
  return () => {
    for (const event of events) app.offEvent(event, handler);
  };
}
