"use client";

/**
 * The platform factory — assembles the Telegram-backed TmaPlatform.
 *
 * This is the ONLY module screens import to obtain capabilities, and even that
 * happens through the React provider in platform/provider.tsx. Swapping in a
 * React Native implementation means writing a sibling factory; no call site
 * changes.
 */

import type { TmaPlatform } from "@/lib/tma/core/capabilities";
import {
  bootWebApp,
  hostPlatform,
  hostVersion,
  isInTelegram,
  supports,
} from "@/lib/tma/platform/telegram-host";
import {
  createBackCapability,
  createHapticsCapability,
  createPrimaryActionCapability,
  createSecondaryActionCapability,
} from "@/lib/tma/platform/telegram-buttons";
import { createDraftStorageCapability } from "@/lib/tma/platform/telegram-storage";
import { createPhotoBlobStore } from "@/lib/tma/platform/indexeddb-photo-store";
import {
  createAppStateCapability,
  createDeepLinkCapability,
  createFileTransferCapability,
  createHomeScreenCapability,
  createHostUiCapability,
  createLocationCapability,
  createThemeCapability,
  createViewportCapability,
} from "@/lib/tma/platform/telegram-viewport";

export { bootWebApp, initDataRaw, isInTelegram } from "@/lib/tma/platform/telegram-host";

/**
 * Build the platform. Capability objects are constructed once and hold no
 * snapshot of host state — each reads live host state per call — so a platform
 * created before telegram-web-app.js finishes loading still behaves correctly
 * once it does.
 */
export function createTelegramPlatform(): TmaPlatform {
  const primaryAction = createPrimaryActionCapability();
  const secondaryAction = createSecondaryActionCapability();
  const back = createBackCapability();
  const haptics = createHapticsCapability();
  const theme = createThemeCapability();
  const viewport = createViewportCapability();
  const draftStorage = createDraftStorageCapability();
  // IndexedDB where available, memory otherwise. This is what makes a photo
  // survive an app kill between shutter and R2 ack.
  const photoBlobs = createPhotoBlobStore();
  const files = createFileTransferCapability();
  const location = createLocationCapability();
  const appState = createAppStateCapability();
  const homeScreen = createHomeScreenCapability();
  const ui = createHostUiCapability();
  const deepLink = createDeepLinkCapability();

  return {
    get isHosted() {
      return isInTelegram();
    },
    get hostVersion() {
      return hostVersion();
    },
    get hostPlatform() {
      return hostPlatform();
    },
    supports,
    haptics,
    primaryAction,
    secondaryAction,
    back,
    theme,
    viewport,
    draftStorage,
    photoBlobs,
    files,
    location,
    appState,
    homeScreen,
    ui,
    deepLink,
  };
}

/** Boot the host (ready + expand) and apply the one-handed portrait lock the
 *  whole driver UI assumes. Idempotent; returns whether the host was present. */
export function bootPlatform(platform: TmaPlatform): boolean {
  const booted = bootWebApp();
  if (booted) platform.viewport.lockOrientation();
  return booted;
}
