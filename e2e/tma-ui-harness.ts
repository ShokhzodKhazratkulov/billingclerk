import type { Locator, Page } from "@playwright/test";

export const TMA_INIT_DATA =
  "query_id=tma-ui&user=%7B%22id%22%3A42%7D&hash=test";

interface BrowserHarness {
  activeResizeListenerCount(): number;
  disableResizeObserver(): void;
  resizeObserverMissing(): boolean;
  telegramMissesBeforeInstall(): number;
  clickBackButton?: () => void;
  clickMainButton?: () => void;
  eventListenerCount?: (event: string) => number;
  mainButtonText?: () => string;
  readyCalls?: () => number;
  setTheme?: (scheme: "light" | "dark") => void;
}

export interface HarnessSnapshot {
  activeResizeListenerCount: number;
  mainButtonText: string | null;
  readyCalls: number | null;
  resizeObserverMissing: boolean;
  telegramMissesBeforeInstall: number;
  themeListenerCount: number | null;
}

export type HarnessAction =
  | "clickBackButton"
  | "clickMainButton"
  | "disableResizeObserver"
  | "setLightTheme";

export async function installBrowserInstrumentation(
  page: Page
): Promise<void> {
  await page.addInitScript(() => {
    let telegramValue: unknown;
    let telegramMissesBeforeInstall = 0;
    Object.defineProperty(window, "Telegram", {
      configurable: true,
      get: () => {
        if (telegramValue === undefined) telegramMissesBeforeInstall += 1;
        return telegramValue;
      },
      set: (value: unknown) => {
        telegramValue = value;
      },
    });

    const activeResizeListeners = new Set<
      EventListenerOrEventListenerObject
    >();
    const nativeAdd = window.addEventListener.bind(window) as (
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions
    ) => void;
    const nativeRemove = window.removeEventListener.bind(window) as (
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | EventListenerOptions
    ) => void;

    window.addEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions
    ) => {
      if (type === "resize") activeResizeListeners.add(listener);
      nativeAdd(type, listener, options);
    }) as typeof window.addEventListener;

    window.removeEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | EventListenerOptions
    ) => {
      if (type === "resize") activeResizeListeners.delete(listener);
      nativeRemove(type, listener, options);
    }) as typeof window.removeEventListener;

    const harnessWindow = window as unknown as {
      __tmaHarness?: BrowserHarness;
    };
    harnessWindow.__tmaHarness = {
      activeResizeListenerCount: () => activeResizeListeners.size,
      disableResizeObserver: () => {
        Object.defineProperty(window, "ResizeObserver", {
          configurable: true,
          value: undefined,
          writable: true,
        });
      },
      resizeObserverMissing: () => typeof ResizeObserver === "undefined",
      telegramMissesBeforeInstall: () => telegramMissesBeforeInstall,
    };
  });
}

export async function installTelegram(
  page: Page,
  initialScheme: "light" | "dark"
): Promise<void> {
  await page.evaluate(
    ({ initData, scheme }) => {
      const eventHandlers = new Map<string, Set<() => void>>();
      const mainHandlers = new Set<() => void>();
      const backHandlers = new Set<() => void>();
      let bootReadyCalls = 0;

      const paramsFor = (nextScheme: "light" | "dark") =>
        nextScheme === "dark"
          ? {
              bg_color: "#030910",
              text_color: "#f4f8fc",
              hint_color: "#b2c0d0",
              secondary_bg_color: "#07101c",
              section_bg_color: "#0b1726",
            }
          : {
              bg_color: "#ffffff",
              text_color: "#091626",
              hint_color: "#4c5b6e",
              secondary_bg_color: "#f4f7fb",
              section_bg_color: "#ffffff",
            };

      const mainButton = {
        text: "",
        color: "",
        textColor: "",
        isVisible: false,
        isActive: true,
        isProgressVisible: false,
        setText(text: string) {
          this.text = text;
          return this;
        },
        onClick(callback: () => void) {
          mainHandlers.add(callback);
          return this;
        },
        offClick(callback: () => void) {
          mainHandlers.delete(callback);
          return this;
        },
        show() {
          this.isVisible = true;
          return this;
        },
        hide() {
          this.isVisible = false;
          return this;
        },
        enable() {
          this.isActive = true;
          return this;
        },
        disable() {
          this.isActive = false;
          return this;
        },
        showProgress() {
          this.isProgressVisible = true;
          return this;
        },
        hideProgress() {
          this.isProgressVisible = false;
          return this;
        },
      };

      const backButton = {
        isVisible: false,
        onClick(callback: () => void) {
          backHandlers.add(callback);
          return this;
        },
        offClick(callback: () => void) {
          backHandlers.delete(callback);
          return this;
        },
        show() {
          this.isVisible = true;
          return this;
        },
        hide() {
          this.isVisible = false;
          return this;
        },
      };

      const webApp = {
        version: "9.6",
        platform: "tdesktop",
        colorScheme: scheme,
        themeParams: paramsFor(scheme),
        initData,
        initDataUnsafe: {},
        viewportHeight: 844,
        viewportStableHeight: 844,
        isExpanded: true,
        MainButton: mainButton,
        BackButton: backButton,
        HapticFeedback: {
          impactOccurred() {},
          notificationOccurred() {},
          selectionChanged() {},
        },
        ready() {
          bootReadyCalls += 1;
        },
        expand() {},
        close() {},
        enableClosingConfirmation() {},
        disableClosingConfirmation() {},
        isVersionAtLeast() {
          return true;
        },
        onEvent(event: string, callback: () => void) {
          const handlers = eventHandlers.get(event) ?? new Set<() => void>();
          handlers.add(callback);
          eventHandlers.set(event, handlers);
        },
        offEvent(event: string, callback: () => void) {
          eventHandlers.get(event)?.delete(callback);
        },
        openLink() {},
        showConfirm(
          _message: string,
          callback: (confirmed: boolean) => void
        ) {
          callback(true);
        },
      };

      // Cast through `unknown` to a LOCAL shape rather than referencing the
      // app's Window.Telegram global: this code is serialized into the browser
      // context, and re-stating the global's property with a looser type here
      // would conflict with the single declaration in
      // src/lib/tma/platform/telegram-host.ts (TS2717).
      const harnessWindow = window as unknown as {
        __tmaTelegram?: { WebApp?: unknown };
        __tmaHarness?: BrowserHarness;
      } & { Telegram?: unknown };
      const harness = harnessWindow.__tmaHarness;
      if (!harness) throw new Error("TMA browser harness was not installed");

      harnessWindow.Telegram = { WebApp: webApp };
      harness.clickBackButton = () => {
        for (const callback of [...backHandlers]) callback();
      };
      harness.clickMainButton = () => {
        for (const callback of [...mainHandlers]) callback();
      };
      harness.eventListenerCount = (event: string) =>
        eventHandlers.get(event)?.size ?? 0;
      harness.mainButtonText = () => mainButton.text;
      harness.readyCalls = () => bootReadyCalls;
      harness.setTheme = (nextScheme: "light" | "dark") => {
        webApp.colorScheme = nextScheme;
        webApp.themeParams = paramsFor(nextScheme);
        for (const callback of [
          ...(eventHandlers.get("themeChanged") ?? []),
        ]) {
          callback();
        }
      };
    },
    { initData: TMA_INIT_DATA, scheme: initialScheme }
  );
}

export async function harnessSnapshot(
  page: Page
): Promise<HarnessSnapshot> {
  return page.evaluate(() => {
    const harness = (
      window as unknown as { __tmaHarness?: BrowserHarness }
    ).__tmaHarness;
    if (!harness) throw new Error("TMA browser harness is missing");
    return {
      activeResizeListenerCount: harness.activeResizeListenerCount(),
      mainButtonText: harness.mainButtonText?.() ?? null,
      readyCalls: harness.readyCalls?.() ?? null,
      resizeObserverMissing: harness.resizeObserverMissing(),
      telegramMissesBeforeInstall: harness.telegramMissesBeforeInstall(),
      themeListenerCount:
        harness.eventListenerCount?.("themeChanged") ?? null,
    };
  });
}

export async function runHarnessAction(
  page: Page,
  action: HarnessAction
): Promise<void> {
  await page.evaluate((requestedAction) => {
    const harness = (
      window as unknown as { __tmaHarness?: BrowserHarness }
    ).__tmaHarness;
    if (!harness) throw new Error("TMA browser harness is missing");
    if (requestedAction === "clickBackButton") harness.clickBackButton?.();
    if (requestedAction === "clickMainButton") harness.clickMainButton?.();
    if (requestedAction === "disableResizeObserver") {
      harness.disableResizeObserver();
    }
    if (requestedAction === "setLightTheme") harness.setTheme?.("light");
  }, action);
}

export async function setRangeValue(
  locator: Locator,
  value: number
): Promise<void> {
  await locator.evaluate((element, nextValue) => {
    const input = element as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set;
    setter?.call(input, String(nextValue));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
}
