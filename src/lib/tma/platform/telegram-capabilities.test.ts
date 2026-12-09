/**
 * Version-gating and fallback behaviour for the Telegram capability adapters.
 *
 * The invariant under test: an unsupported capability must be SAFE to call and
 * degrade quietly. A driver on an old client must never hit a thrown error
 * because the host lacks an API.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { TMA_MIN_VERSION } from "@/lib/tma/core/capabilities";
import { isVersionAtLeast } from "@/lib/tma/core/version";
import {
  createDraftStorageCapability,
  createMemoryPhotoBlobStore,
} from "@/lib/tma/platform/telegram-storage";
import {
  createPrimaryActionCapability,
  createSecondaryActionCapability,
  createHapticsCapability,
} from "@/lib/tma/platform/telegram-buttons";
import {
  createAppStateCapability,
  createFileTransferCapability,
  createHomeScreenCapability,
  createHostUiCapability,
  createViewportCapability,
} from "@/lib/tma/platform/telegram-viewport";

interface FakeButton {
  text: string;
  visible: boolean;
  enabled: boolean;
  progress: boolean;
  handlers: Array<() => void>;
}

function makeButton(): FakeButton & Record<string, unknown> {
  const state: FakeButton = {
    text: "",
    visible: false,
    enabled: true,
    progress: false,
    handlers: [],
  };
  const api = {
    ...state,
    setText(text: string) {
      api.text = text;
      return api;
    },
    onClick(cb: () => void) {
      api.handlers.push(cb);
      return api;
    },
    offClick(cb: () => void) {
      api.handlers = api.handlers.filter((h) => h !== cb);
      return api;
    },
    show() {
      api.visible = true;
      return api;
    },
    hide() {
      api.visible = false;
      return api;
    },
    enable() {
      api.enabled = true;
      return api;
    },
    disable() {
      api.enabled = false;
      return api;
    },
    showProgress() {
      api.progress = true;
      return api;
    },
    hideProgress() {
      api.progress = false;
      return api;
    },
  };
  return api as FakeButton & Record<string, unknown>;
}

/** Install a fake WebApp reporting `version`. Only the pieces a given test
 *  needs are provided, mirroring how an older client genuinely lacks fields. */
function installWebApp(version: string, extra: Record<string, unknown> = {}) {
  const mainButton = makeButton();
  const secondaryButton = makeButton();
  const app = {
    version,
    platform: "ios",
    colorScheme: "light",
    themeParams: {},
    initData: "query_id=AA&hash=deadbeef",
    initDataUnsafe: {},
    viewportHeight: 800,
    viewportStableHeight: 780,
    isExpanded: true,
    MainButton: mainButton,
    BackButton: makeButton(),
    HapticFeedback: {
      impactOccurred: vi.fn(),
      notificationOccurred: vi.fn(),
      selectionChanged: vi.fn(),
    },
    ready: vi.fn(),
    expand: vi.fn(),
    close: vi.fn(),
    enableClosingConfirmation: vi.fn(),
    disableClosingConfirmation: vi.fn(),
    isVersionAtLeast: (required: string) => isVersionAtLeast(version, required),
    onEvent: vi.fn(),
    offEvent: vi.fn(),
    openLink: vi.fn(),
    showConfirm: vi.fn(),
    ...extra,
  };
  (globalThis as unknown as { window: unknown }).window = { Telegram: { WebApp: app } };
  return { app, mainButton, secondaryButton };
}

afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window;
  vi.restoreAllMocks();
});

describe("primary action button", () => {
  it("registers exactly one handler across repeated set() calls", () => {
    const { mainButton } = installWebApp("9.1");
    const button = createPrimaryActionCapability();
    const first = vi.fn();
    const second = vi.fn();

    button.set({ text: "Check in", visible: true, onClick: first });
    button.set({ text: "Check in", visible: true, onClick: second });

    // A re-render must not stack a second global onClick registration.
    expect(mainButton.handlers).toHaveLength(1);
    mainButton.handlers[0]();
    // ...and the surviving handler must invoke the LATEST closure.
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("hides and unbinds so the next screen inherits no stale action", () => {
    const { mainButton } = installWebApp("9.1");
    const button = createPrimaryActionCapability();
    button.set({ text: "Deliver", visible: true, onClick: vi.fn() });
    button.hide();
    expect(mainButton.visible).toBe(false);
    expect(mainButton.handlers).toHaveLength(0);
  });

  it("gates the progress spinner behind the 6.1 base version", () => {
    const { mainButton } = installWebApp("6.0");
    const button = createPrimaryActionCapability();
    button.set({ text: "Sign", visible: true, progress: true, onClick: vi.fn() });
    expect(mainButton.visible).toBe(true);
    expect(mainButton.progress).toBe(false);
  });
});

describe("secondary action button", () => {
  it("is unsupported below 7.10 and safe to call", () => {
    installWebApp("7.9", { SecondaryButton: makeButton() });
    const button = createSecondaryActionCapability();
    expect(button.isSupported).toBe(false);
    expect(() => button.set({ text: "Report delay", visible: true, onClick: vi.fn() })).not.toThrow();
  });

  it("is supported at exactly 7.10", () => {
    const secondary = makeButton();
    installWebApp("7.10", { SecondaryButton: secondary });
    const button = createSecondaryActionCapability();
    expect(button.isSupported).toBe(true);
    button.set({ text: "Report delay", visible: true, onClick: vi.fn() });
    expect(secondary.visible).toBe(true);
  });
});

describe("haptics", () => {
  it("no-ops below 6.1 instead of throwing", () => {
    const { app } = installWebApp("6.0");
    const haptics = createHapticsCapability();
    haptics.impact();
    haptics.notify("success");
    haptics.selection();
    expect(app.HapticFeedback.impactOccurred).not.toHaveBeenCalled();
    expect(app.HapticFeedback.notificationOccurred).not.toHaveBeenCalled();
  });

  it("fires on 6.1+", () => {
    const { app } = installWebApp("6.1");
    createHapticsCapability().notify("error");
    expect(app.HapticFeedback.notificationOccurred).toHaveBeenCalledWith("error");
  });
});

describe("draft storage backend selection", () => {
  const asyncStore = () => ({
    getItem: (_k: string, cb: (e: string | null, v?: string | null) => void) => cb(null, "stored"),
    setItem: (_k: string, _v: string, cb?: (e: string | null) => void) => cb?.(null),
    removeItem: (_k: string, cb?: (e: string | null) => void) => cb?.(null),
  });

  it("prefers DeviceStorage on 9.0+", () => {
    installWebApp("9.0", { DeviceStorage: asyncStore(), CloudStorage: asyncStore() });
    expect(createDraftStorageCapability().backend).toBe("device");
  });

  it("falls back to CloudStorage below 9.0", () => {
    installWebApp("8.0", { CloudStorage: asyncStore() });
    expect(createDraftStorageCapability().backend).toBe("cloud");
  });

  it("falls back to memory when neither store exists", async () => {
    installWebApp("6.1");
    const storage = createDraftStorageCapability();
    expect(storage.backend).toBe("memory");
    await storage.set("draft", "value");
    await expect(storage.get("draft")).resolves.toBe("value");
    await storage.remove("draft");
    await expect(storage.get("draft")).resolves.toBeNull();
  });

  it("treats a read error as an absent draft rather than a failure", async () => {
    installWebApp("9.0", {
      DeviceStorage: {
        getItem: (_k: string, cb: (e: string | null, v?: string | null) => void) =>
          cb("UNSUPPORTED"),
        setItem: (_k: string, _v: string, cb?: (e: string | null) => void) => cb?.(null),
        removeItem: (_k: string, cb?: (e: string | null) => void) => cb?.(null),
      },
    });
    await expect(createDraftStorageCapability().get("draft")).resolves.toBeNull();
  });
});

describe("photo blob staging (Phase 1 memory backend)", () => {
  it("round-trips bytes and reports the pending set", async () => {
    const store = createMemoryPhotoBlobStore();
    const blob = new Blob(["front-photo"], { type: "image/jpeg" });
    await store.put("photo-1", blob);
    await expect(store.pendingIds()).resolves.toEqual(["photo-1"]);
    await expect(store.get("photo-1")).resolves.toBe(blob);
    await store.remove("photo-1");
    await expect(store.pendingIds()).resolves.toEqual([]);
  });

  it("reports isSupported false so callers know bytes are not durable yet", () => {
    expect(createMemoryPhotoBlobStore().isSupported).toBe(false);
  });
});

describe("viewport safe areas", () => {
  it("reports zero insets below 8.0 rather than reading absent fields", () => {
    installWebApp("7.10", { safeAreaInset: { top: 44 }, contentSafeAreaInset: { top: 56 } });
    const snapshot = createViewportCapability().current();
    expect(snapshot.safeArea.top).toBe(0);
    expect(snapshot.contentSafeArea.top).toBe(0);
  });

  it("reads live insets on 8.0+ and fills absent edges with zero", () => {
    installWebApp("8.0", { safeAreaInset: { top: 44 }, contentSafeAreaInset: { top: 56 } });
    const snapshot = createViewportCapability().current();
    expect(snapshot.safeArea).toEqual({ top: 44, bottom: 0, left: 0, right: 0 });
    expect(snapshot.contentSafeArea.top).toBe(56);
  });

  it("no-ops lockOrientation below 8.0", () => {
    const lockOrientation = vi.fn();
    installWebApp("7.10", { lockOrientation });
    createViewportCapability().lockOrientation();
    expect(lockOrientation).not.toHaveBeenCalled();
  });
});

describe("app state", () => {
  it("reports active on clients without isActive so uploads keep running", () => {
    installWebApp("7.10");
    const appState = createAppStateCapability();
    expect(appState.isSupported).toBe(false);
    expect(appState.isActive()).toBe(true);
  });

  it("reflects host isActive on 8.0+", () => {
    installWebApp("8.0", { isActive: false });
    expect(createAppStateCapability().isActive()).toBe(false);
  });
});

describe("file transfer", () => {
  it("reports no download support below 8.0 and resolves false", async () => {
    installWebApp("7.10", { downloadFile: vi.fn() });
    const files = createFileTransferCapability();
    expect(files.canDownload).toBe(false);
    await expect(files.download("https://example.com/bol.pdf", "bol.pdf")).resolves.toBe(false);
  });

  it("downloads on 8.0+ and reports the host's acceptance", async () => {
    const downloadFile = vi.fn(
      (_params: unknown, cb?: (accepted: boolean) => void) => cb?.(true)
    );
    installWebApp("8.0", { downloadFile });
    const files = createFileTransferCapability();
    await expect(files.download("https://example.com/bol.pdf", "bol.pdf")).resolves.toBe(true);
    expect(downloadFile).toHaveBeenCalledWith(
      { url: "https://example.com/bol.pdf", file_name: "bol.pdf" },
      expect.any(Function)
    );
  });
});

describe("home screen", () => {
  it("reports unsupported below 8.0", async () => {
    installWebApp("7.10");
    const homeScreen = createHomeScreenCapability();
    expect(homeScreen.isSupported).toBe(false);
    await expect(homeScreen.check()).resolves.toBe("unsupported");
  });

  it("maps host status values on 8.0+", async () => {
    installWebApp("8.0", {
      checkHomeScreenStatus: (cb: (status: string) => void) => cb("added"),
    });
    await expect(createHomeScreenCapability().check()).resolves.toBe("added");
  });
});

describe("host ui", () => {
  it("no-ops hideKeyboard below 9.1", () => {
    const hideKeyboard = vi.fn();
    installWebApp("9.0", { hideKeyboard });
    createHostUiCapability().hideKeyboard();
    expect(hideKeyboard).not.toHaveBeenCalled();
  });

  it("calls hideKeyboard on 9.1+", () => {
    const hideKeyboard = vi.fn();
    installWebApp("9.1", { hideKeyboard });
    createHostUiCapability().hideKeyboard();
    expect(hideKeyboard).toHaveBeenCalled();
  });

  it("toggles closing confirmation only while dirty", () => {
    const { app } = installWebApp("6.1");
    const ui = createHostUiCapability();
    ui.setClosingConfirmation(true);
    expect(app.enableClosingConfirmation).toHaveBeenCalled();
    ui.setClosingConfirmation(false);
    expect(app.disableClosingConfirmation).toHaveBeenCalled();
  });
});

describe("capability safety on a bare host", () => {
  it("every capability is safe to call with no Telegram present", async () => {
    const primary = createPrimaryActionCapability();
    const secondary = createSecondaryActionCapability();
    const haptics = createHapticsCapability();
    const viewport = createViewportCapability();
    const files = createFileTransferCapability();
    const homeScreen = createHomeScreenCapability();
    const ui = createHostUiCapability();

    expect(() => {
      primary.set({ text: "x", visible: true, onClick: () => {} });
      primary.hide();
      secondary.hide();
      haptics.impact();
      viewport.expand();
      viewport.lockOrientation();
      viewport.requestFullscreen();
      ui.hideKeyboard();
      ui.setClosingConfirmation(true);
    }).not.toThrow();

    expect(viewport.current().safeArea).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
    await expect(files.download("u", "f")).resolves.toBe(false);
    await expect(files.shareMessage("m")).resolves.toBe(false);
    await expect(homeScreen.check()).resolves.toBe("unsupported");
  });
});

describe("declared version gates", () => {
  it("matches the first-party Bot API minimums", () => {
    expect(TMA_MIN_VERSION.secondaryButton).toBe("7.10");
    expect(TMA_MIN_VERSION.deviceStorage).toBe("9.0");
    expect(TMA_MIN_VERSION.hideKeyboard).toBe("9.1");
    expect(TMA_MIN_VERSION.downloadFile).toBe("8.0");
  });
});
