"use client";

/**
 * Telegram implementations of the action-button and back-navigation
 * capabilities. Imported only by the platform factory — screens consume the
 * interfaces from core/capabilities.ts.
 */

import type {
  ActionButtonCapability,
  ActionButtonState,
  BackNavigationCapability,
  HapticsCapability,
} from "@/lib/tma/core/capabilities";
import { TMA_MIN_VERSION } from "@/lib/tma/core/capabilities";
import {
  getWebApp,
  isInTelegram,
  supports,
  type TelegramActionButton,
} from "@/lib/tma/platform/telegram-host";

/**
 * Bind one Telegram action button (MainButton or SecondaryButton).
 *
 * The handler is held in a mutable cell and registered ONCE per binding, so a
 * screen re-rendering with a new closure does not leak a second onClick
 * registration onto a global host button. `hide()` fully unbinds — screens must
 * call it on unmount or the next screen inherits a stale action.
 */
function createActionButton(
  resolve: () => TelegramActionButton | null,
  isSupportedNow: () => boolean
): ActionButtonCapability {
  let boundHandler: (() => void) | null = null;
  let latestOnClick: (() => void) | null = null;

  const detach = (button: TelegramActionButton | null) => {
    if (button && boundHandler) button.offClick(boundHandler);
    boundHandler = null;
    latestOnClick = null;
  };

  return {
    get isSupported() {
      return isSupportedNow();
    },
    set(state: ActionButtonState) {
      const button = resolve();
      if (!button) return;

      if (!state.visible) {
        detach(button);
        button.hide();
        return;
      }

      latestOnClick = state.onClick;
      if (!boundHandler) {
        boundHandler = () => latestOnClick?.();
        button.onClick(boundHandler);
      }

      button.setText(state.text);
      button.show();
      if (state.enabled === false) button.disable();
      else button.enable();

      // showProgress/hideProgress are 6.1+, while the buttons themselves
      // predate it — gate the spinner, not the button.
      if (supports(TMA_MIN_VERSION.base)) {
        if (state.progress) button.showProgress(true);
        else button.hideProgress();
      }
    },
    hide() {
      const button = resolve();
      detach(button);
      button?.hide();
    },
  };
}

/** MainButton — available in every Telegram client, so support tracks only
 *  "are we hosted at all". */
export function createPrimaryActionCapability(): ActionButtonCapability {
  return createActionButton(() => getWebApp()?.MainButton ?? null, isInTelegram);
}

/**
 * SecondaryButton — Bot API 7.10+. Below that the host object is absent and
 * every method no-ops, so screens fall back to an in-page control. Note 7.10
 * outranks 7.9 only under numeric comparison; see core/version.ts.
 */
export function createSecondaryActionCapability(): ActionButtonCapability {
  const isSupportedNow = () =>
    isInTelegram() &&
    supports(TMA_MIN_VERSION.secondaryButton) &&
    Boolean(getWebApp()?.SecondaryButton);
  return createActionButton(() => getWebApp()?.SecondaryButton ?? null, isSupportedNow);
}

/**
 * BackButton — the screen stack's pop affordance. Never rendered in-app when
 * the host provides it; `isSupported === false` is the signal for a screen to
 * draw its own arrow.
 */
export function createBackCapability(): BackNavigationCapability {
  let boundHandler: (() => void) | null = null;
  let latestOnBack: (() => void) | null = null;

  return {
    get isSupported() {
      return isInTelegram();
    },
    show(onBack: () => void) {
      const button = getWebApp()?.BackButton;
      if (!button) return;
      latestOnBack = onBack;
      if (!boundHandler) {
        boundHandler = () => latestOnBack?.();
        button.onClick(boundHandler);
      }
      button.show();
    },
    hide() {
      const button = getWebApp()?.BackButton;
      if (button && boundHandler) button.offClick(boundHandler);
      boundHandler = null;
      latestOnBack = null;
      button?.hide();
    },
  };
}

/** Haptics — 6.1+. Silent no-op below, never an error path. */
export function createHapticsCapability(): HapticsCapability {
  const enabled = () => supports(TMA_MIN_VERSION.base);
  return {
    get isSupported() {
      return enabled();
    },
    impact(style = "light") {
      if (!enabled()) return;
      getWebApp()?.HapticFeedback.impactOccurred(style);
    },
    notify(type) {
      if (!enabled()) return;
      getWebApp()?.HapticFeedback.notificationOccurred(type);
    },
    selection() {
      if (!enabled()) return;
      getWebApp()?.HapticFeedback.selectionChanged();
    },
  };
}
