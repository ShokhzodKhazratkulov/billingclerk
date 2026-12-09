"use client";

/**
 * Viewport, theme, app-state, home-screen, file-transfer, location, host-UI and
 * deep-link capabilities backed by the Telegram client.
 */

import type {
  AppStateCapability,
  DeepLinkCapability,
  FileTransferCapability,
  HomeScreenCapability,
  HomeScreenStatus,
  HostThemeSnapshot,
  HostUiCapability,
  LocationCapability,
  SafeAreaInsets,
  ThemeCapability,
  ViewportCapability,
  ViewportSnapshot,
} from "@/lib/tma/core/capabilities";
import { TMA_MIN_VERSION } from "@/lib/tma/core/capabilities";
import {
  getWebApp,
  isInTelegram,
  onHostEvents,
  supports,
  type TelegramSafeAreaInset,
} from "@/lib/tma/platform/telegram-host";

const ZERO_INSETS: SafeAreaInsets = { top: 0, bottom: 0, left: 0, right: 0 };

/** Normalize a possibly-absent host inset. Insets are read from live host
 *  state on every snapshot and never cached: Telegram emits safeAreaChanged
 *  and contentSafeAreaChanged as the chrome moves, and a hardcoded value
 *  strands sticky UI under the notch. */
function toInsets(raw: TelegramSafeAreaInset | undefined): SafeAreaInsets {
  if (!raw) return ZERO_INSETS;
  return {
    top: raw.top ?? 0,
    bottom: raw.bottom ?? 0,
    left: raw.left ?? 0,
    right: raw.right ?? 0,
  };
}

export function createViewportCapability(): ViewportCapability {
  const snapshot = (): ViewportSnapshot => {
    const app = getWebApp();
    return {
      safeArea: supports(TMA_MIN_VERSION.safeArea) ? toInsets(app?.safeAreaInset) : ZERO_INSETS,
      contentSafeArea: supports(TMA_MIN_VERSION.contentSafeArea)
        ? toInsets(app?.contentSafeAreaInset)
        : ZERO_INSETS,
      height: app?.viewportStableHeight ?? app?.viewportHeight ?? 0,
      isExpanded: app?.isExpanded ?? false,
    };
  };

  return {
    get isSupported() {
      return isInTelegram();
    },
    expand() {
      getWebApp()?.expand();
    },
    lockOrientation() {
      if (!supports(TMA_MIN_VERSION.lockOrientation)) return;
      getWebApp()?.lockOrientation?.();
    },
    requestFullscreen() {
      if (!supports(TMA_MIN_VERSION.fullscreen)) return;
      getWebApp()?.requestFullscreen?.();
    },
    current: snapshot,
    subscribe(onChange) {
      onChange(snapshot());
      return onHostEvents(
        ["viewportChanged", "safeAreaChanged", "contentSafeAreaChanged", "fullscreenChanged"],
        () => onChange(snapshot())
      );
    },
  };
}

export function createThemeCapability(): ThemeCapability {
  const snapshot = (): HostThemeSnapshot => {
    const app = getWebApp();
    const params = app?.themeParams ?? {};
    return {
      scheme: app?.colorScheme ?? "light",
      background: params.bg_color,
      text: params.text_color,
      hint: params.hint_color,
      canvas: params.secondary_bg_color,
      section: params.section_bg_color ?? params.bg_color,
    };
  };

  return {
    current: snapshot,
    subscribe(onChange) {
      onChange(snapshot());
      return onHostEvents(["themeChanged"], () => onChange(snapshot()));
    },
  };
}

/** isActive (8.0) drives pause/resume of the photo upload queue. Below 8.0 the
 *  app is reported permanently active, which keeps uploads running — the safe
 *  direction, since a stalled queue loses photos while an over-eager one only
 *  wastes a retry. */
export function createAppStateCapability(): AppStateCapability {
  const supported = () => supports(TMA_MIN_VERSION.isActive);
  return {
    get isSupported() {
      return supported();
    },
    isActive() {
      if (!supported()) return true;
      return getWebApp()?.isActive ?? true;
    },
    subscribe(onChange) {
      if (!supported()) return () => undefined;
      return onHostEvents(["activated", "deactivated"], () =>
        onChange(getWebApp()?.isActive ?? true)
      );
    },
  };
}

export function createHomeScreenCapability(): HomeScreenCapability {
  const supported = () => supports(TMA_MIN_VERSION.homeScreen);
  return {
    get isSupported() {
      return supported();
    },
    check() {
      if (!supported()) return Promise.resolve<HomeScreenStatus>("unsupported");
      const app = getWebApp();
      if (!app?.checkHomeScreenStatus) return Promise.resolve<HomeScreenStatus>("unsupported");
      return new Promise<HomeScreenStatus>((resolve) => {
        // The host may never invoke the callback on an unsupported surface;
        // resolve "unknown" rather than leaving the caller's promise pending
        // forever behind a prompt the driver never sees.
        const timer = setTimeout(() => resolve("unknown"), 3_000);
        app.checkHomeScreenStatus?.((status) => {
          clearTimeout(timer);
          resolve(status === "added" || status === "missed" ? status : "unknown");
        });
      });
    },
    add() {
      if (!supported()) return;
      getWebApp()?.addToHomeScreen?.();
    },
  };
}

export function createFileTransferCapability(): FileTransferCapability {
  const canDownload = () =>
    supports(TMA_MIN_VERSION.downloadFile) && Boolean(getWebApp()?.downloadFile);
  const canShare = () =>
    supports(TMA_MIN_VERSION.shareMessage) && Boolean(getWebApp()?.shareMessage);

  return {
    get canDownload() {
      return canDownload();
    },
    get canShareMessage() {
      return canShare();
    },
    download(url, fileName) {
      if (!canDownload()) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 10_000);
        getWebApp()?.downloadFile?.({ url, file_name: fileName }, (accepted) => {
          clearTimeout(timer);
          resolve(Boolean(accepted));
        });
      });
    },
    shareMessage(preparedMessageId) {
      if (!canShare()) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 10_000);
        getWebApp()?.shareMessage?.(preparedMessageId, (sent) => {
          clearTimeout(timer);
          resolve(Boolean(sent));
        });
      });
    },
    openExternal(url) {
      const app = getWebApp();
      if (app) {
        app.openLink(url);
        return;
      }
      if (typeof window !== "undefined") {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    },
  };
}

/**
 * LocationManager (8.0) with a navigator.geolocation fallback for browser
 * preview. OPTIONAL by design: null is a normal outcome (denied, unavailable,
 * old client) and every flow must complete without it.
 */
export function createLocationCapability(): LocationCapability {
  return {
    get isSupported() {
      return (
        (supports(TMA_MIN_VERSION.locationManager) && Boolean(getWebApp()?.LocationManager)) ||
        (typeof navigator !== "undefined" && Boolean(navigator.geolocation))
      );
    },
    getOnce() {
      const manager = getWebApp()?.LocationManager;
      if (manager && supports(TMA_MIN_VERSION.locationManager)) {
        return new Promise((resolve) => {
          const timer = setTimeout(() => resolve(null), 10_000);
          const request = () =>
            manager.getLocation((data) => {
              clearTimeout(timer);
              if (!data) return resolve(null);
              resolve({
                lat: data.latitude,
                lng: data.longitude,
                accuracy: data.horizontal_accuracy,
              });
            });
          if (manager.isInited) request();
          else manager.init(() => request());
        });
      }

      if (typeof navigator !== "undefined" && navigator.geolocation) {
        return new Promise((resolve) => {
          navigator.geolocation.getCurrentPosition(
            (position) =>
              resolve({
                lat: position.coords.latitude,
                lng: position.coords.longitude,
                accuracy: position.coords.accuracy,
              }),
            () => resolve(null),
            { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 }
          );
        });
      }

      return Promise.resolve(null);
    },
  };
}

export function createHostUiCapability(): HostUiCapability {
  return {
    setClosingConfirmation(enabled) {
      const app = getWebApp();
      if (!app || !supports(TMA_MIN_VERSION.base)) return;
      if (enabled) app.enableClosingConfirmation();
      else app.disableClosingConfirmation();
    },
    confirm(message) {
      const app = getWebApp();
      if (app && supports(TMA_MIN_VERSION.base)) {
        return new Promise<boolean>((resolve) => app.showConfirm(message, resolve));
      }
      if (typeof window !== "undefined") return Promise.resolve(window.confirm(message));
      return Promise.resolve(false);
    },
    hideKeyboard() {
      if (!supports(TMA_MIN_VERSION.hideKeyboard)) return;
      getWebApp()?.hideKeyboard?.();
    },
  };
}

/** startapp payload from a t.me link. Read-only convenience — never trusted
 *  for auth, since only initData is validated server-side. */
export function createDeepLinkCapability(): DeepLinkCapability {
  return {
    startParam() {
      return getWebApp()?.initDataUnsafe?.start_param ?? null;
    },
  };
}
