"use client";

/**
 * React binding for the platform capabilities.
 *
 * Screens call these hooks instead of touching Telegram. The hooks own the
 * subscribe/teardown lifecycle so a screen declares intent ("this is my primary
 * action") and never manages global host button state by hand.
 */

import * as React from "react";
import type { TmaPlatform, ViewportSnapshot } from "@/lib/tma/core/capabilities";
import { bootPlatform, createTelegramPlatform } from "@/lib/tma/platform";

const PlatformContext = React.createContext<TmaPlatform | null>(null);

export function TmaPlatformProvider({ children }: { children: React.ReactNode }) {
  // One platform per mount. Capabilities read live host state per call, so
  // creating this before telegram-web-app.js loads is safe.
  const [platform] = React.useState(() => createTelegramPlatform());
  const [booted, setBooted] = React.useState(false);

  React.useEffect(() => {
    if (bootPlatform(platform)) {
      setBooted(true);
      return;
    }
    // The script is afterInteractive: poll until window.Telegram.WebApp exists.
    // Without this, a late load leaves the app permanently in browser-preview
    // mode inside a real Telegram client.
    const timer = setInterval(() => {
      if (bootPlatform(platform)) {
        setBooted(true);
        clearInterval(timer);
      }
    }, 100);
    const stop = setTimeout(() => clearInterval(timer), 5_000);
    return () => {
      clearInterval(timer);
      clearTimeout(stop);
    };
  }, [platform]);

  const value = React.useMemo(() => platform, [platform]);
  // `booted` is intentionally not part of the context value: capabilities are
  // live-reading, so consumers do not need to re-render when boot completes.
  // Hooks that must re-arm after a late load take it via useHostReady().
  return (
    <PlatformContext.Provider value={value}>
      <HostReadyContext.Provider value={booted}>{children}</HostReadyContext.Provider>
    </PlatformContext.Provider>
  );
}

const HostReadyContext = React.createContext(false);

export function useTmaPlatform(): TmaPlatform {
  const platform = React.useContext(PlatformContext);
  if (!platform) {
    throw new Error("useTmaPlatform must be used inside <TmaPlatformProvider>");
  }
  return platform;
}

/** True once the host has actually booted (or immediately in browser preview
 *  after the poll window closes). */
export function useHostReady(): boolean {
  return React.useContext(HostReadyContext);
}

/**
 * Keep a callback in a ref so effects can depend on stable values while still
 * invoking the latest closure. Prevents re-registering global host handlers on
 * every render.
 */
function useLatest<T>(value: T): React.RefObject<T> {
  const ref = React.useRef(value);
  React.useEffect(() => {
    ref.current = value;
  });
  return ref as React.RefObject<T>;
}

export interface PrimaryActionOptions {
  text: string;
  visible: boolean;
  enabled?: boolean;
  progress?: boolean;
  onClick: () => void;
}

/**
 * Bind this screen's primary action to the host button for as long as the
 * component is mounted with visible=true. Returns whether the host renders it —
 * false means the screen must draw its own control, and screens must never
 * render both.
 */
export function usePrimaryAction(options: PrimaryActionOptions): boolean {
  const platform = useTmaPlatform();
  const { text, visible, enabled = true, progress = false, onClick } = options;
  const onClickRef = useLatest(onClick);

  React.useEffect(() => {
    const button = platform.primaryAction;
    button.set({
      text,
      visible,
      enabled,
      progress,
      onClick: () => onClickRef.current?.(),
    });
    return () => button.hide();
  }, [platform, text, visible, enabled, progress, onClickRef]);

  return platform.primaryAction.isSupported;
}

/** Same contract as usePrimaryAction, for the SecondaryButton (7.10+). */
export function useSecondaryAction(options: PrimaryActionOptions): boolean {
  const platform = useTmaPlatform();
  const { text, visible, enabled = true, progress = false, onClick } = options;
  const onClickRef = useLatest(onClick);

  React.useEffect(() => {
    const button = platform.secondaryAction;
    if (!button.isSupported) return;
    button.set({
      text,
      visible,
      enabled,
      progress,
      onClick: () => onClickRef.current?.(),
    });
    return () => button.hide();
  }, [platform, text, visible, enabled, progress, onClickRef]);

  return platform.secondaryAction.isSupported;
}

/** Bind the host back affordance while mounted with visible=true. */
export function useBackNavigation(onBack: () => void, visible = true): boolean {
  const platform = useTmaPlatform();
  const onBackRef = useLatest(onBack);

  React.useEffect(() => {
    const back = platform.back;
    if (!visible) {
      back.hide();
      return;
    }
    back.show(() => onBackRef.current?.());
    return () => back.hide();
  }, [platform, visible, onBackRef]);

  return platform.back.isSupported;
}

/**
 * Subscribe to host theme changes. `ready` re-arms the subscription after a
 * late script load: a mount-only effect would apply the light fallback and
 * never subscribe, stranding a dark-mode driver on a white app.
 */
export function useHostTheme(onChange: () => void): void {
  const platform = useTmaPlatform();
  const ready = useHostReady();
  const onChangeRef = useLatest(onChange);

  React.useEffect(() => {
    return platform.theme.subscribe(() => onChangeRef.current?.());
  }, [platform, ready, onChangeRef]);
}

/** Live viewport snapshot, including safe-area insets, re-read on every host
 *  change event rather than sampled once at mount. */
export function useViewport(): ViewportSnapshot {
  const platform = useTmaPlatform();
  const ready = useHostReady();
  const [snapshot, setSnapshot] = React.useState<ViewportSnapshot>(() =>
    platform.viewport.current()
  );

  React.useEffect(() => {
    return platform.viewport.subscribe(setSnapshot);
  }, [platform, ready]);

  return snapshot;
}

/** Pause/resume work across background transitions (the photo upload queue). */
export function useAppActive(): boolean {
  const platform = useTmaPlatform();
  const [active, setActive] = React.useState(() => platform.appState.isActive());

  React.useEffect(() => {
    return platform.appState.subscribe(setActive);
  }, [platform]);

  return active;
}

/**
 * Guard against accidental swipe-to-close while capture state is dirty. Always
 * clears the flag on unmount so a screen that unmounts mid-edit cannot leave
 * the confirmation stuck on for the rest of the session.
 */
export function useClosingConfirmation(dirty: boolean): void {
  const platform = useTmaPlatform();
  React.useEffect(() => {
    platform.ui.setClosingConfirmation(dirty);
    return () => platform.ui.setClosingConfirmation(false);
  }, [platform, dirty]);
}
