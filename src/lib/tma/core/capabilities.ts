/**
 * Driver TMA — platform capability interfaces.
 *
 * The contract between the portable core/UI and whatever host the app runs on.
 * This file is pure TypeScript: no React, no DOM, no Telegram, no Next. The
 * Telegram implementation lives in `src/lib/tma/platform/`; a React Native
 * implementation slots in later WITHOUT any call site changing.
 *
 * Every capability answers "is this host able to do X?" through an
 * `isSupported` flag rather than throwing, so screens degrade instead of
 * breaking on old clients. A capability that is unsupported must still be
 * SAFE to call — implementations no-op (or return a documented fallback)
 * rather than throw.
 */

/** Minimum Bot API versions, verified 2026-07-24 against BOTH the live
 *  core.telegram.org/bots/webapps changelog AND the `@since` annotations in
 *  @telegram-apps/bridge 3.x method types. Where the two disagreed with the
 *  original spec, the first-party sources win — SecondaryButton is 7.10, not
 *  8.0 as the project brief stated. */
export const TMA_MIN_VERSION = {
  /** showProgress/hideProgress, haptics, closing confirmation, showConfirm. */
  base: "6.1",
  secondaryButton: "7.10",
  bottomBarColor: "7.10",
  safeArea: "8.0",
  contentSafeArea: "8.0",
  fullscreen: "8.0",
  lockOrientation: "8.0",
  homeScreen: "8.0",
  downloadFile: "8.0",
  shareMessage: "8.0",
  isActive: "8.0",
  locationManager: "8.0",
  deviceStorage: "9.0",
  secureStorage: "9.0",
  hideKeyboard: "9.1",
} as const;

export type TmaColorScheme = "light" | "dark";

/** A subscription teardown. Every subscribe* method returns one; calling it
 *  twice must be safe. */
export type Unsubscribe = () => void;

// ── Haptics ──────────────────────────────────────────────────────────────────

export interface HapticsCapability {
  readonly isSupported: boolean;
  /** Physical tap feedback for a primary action press. */
  impact(style?: "light" | "medium" | "heavy" | "rigid" | "soft"): void;
  /** Result feedback after a mutation resolves. */
  notify(type: "success" | "error" | "warning"): void;
  /** Discrete feedback for segmented controls and pickers. */
  selection(): void;
}

// ── Action buttons ───────────────────────────────────────────────────────────

export interface ActionButtonState {
  text: string;
  visible: boolean;
  enabled?: boolean;
  /** Show the host's spinner during an in-flight mutation. */
  progress?: boolean;
  onClick: () => void;
}

/**
 * A host-owned action button (Telegram MainButton / SecondaryButton today, a
 * sticky in-app button under React Native tomorrow).
 *
 * `isSupported === false` means the host renders no button of its own and the
 * screen must draw its own fallback control. Exactly ONE visible primary
 * action per screen — never a host button and an in-app duplicate at once.
 */
export interface ActionButtonCapability {
  readonly isSupported: boolean;
  set(state: ActionButtonState): void;
  hide(): void;
}

// ── Back navigation ──────────────────────────────────────────────────────────

export interface BackNavigationCapability {
  readonly isSupported: boolean;
  /** Show the host back affordance and route presses to `onBack`. */
  show(onBack: () => void): void;
  hide(): void;
}

// ── Theme ────────────────────────────────────────────────────────────────────

/** Raw host theme input. Values are host-format color strings (Telegram sends
 *  `#rrggbb`); the core resolves and contrast-checks them before use. */
export interface HostThemeSnapshot {
  scheme: TmaColorScheme;
  background?: string;
  text?: string;
  hint?: string;
  canvas?: string;
  section?: string;
}

export interface ThemeCapability {
  current(): HostThemeSnapshot;
  subscribe(onChange: (snapshot: HostThemeSnapshot) => void): Unsubscribe;
}

// ── Viewport / safe areas ────────────────────────────────────────────────────

export interface SafeAreaInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface ViewportSnapshot {
  /** Device safe area (notch, home indicator). */
  safeArea: SafeAreaInsets;
  /** Telegram chrome inset — the app header overlaying content. */
  contentSafeArea: SafeAreaInsets;
  height: number;
  isExpanded: boolean;
}

export interface ViewportCapability {
  readonly isSupported: boolean;
  expand(): void;
  /** Portrait lock — the whole driver UI is one-handed portrait. Version-gated;
   *  a no-op where unsupported. */
  lockOrientation(): void;
  requestFullscreen(): void;
  current(): ViewportSnapshot;
  subscribe(onChange: (snapshot: ViewportSnapshot) => void): Unsubscribe;
}

// ── Storage ──────────────────────────────────────────────────────────────────

/**
 * Async key/value storage for IN-PROGRESS CAPTURE **METADATA**.
 *
 * COMPLIANCE (non-negotiable): initData is a bearer credential and is NEVER
 * written here — not to DeviceStorage, not to SecureStorage, not to
 * CloudStorage, not to localStorage.
 *
 * Scope is checklist progress, damage annotations, and upload-queue bookkeeping
 * so an app kill does not lose a 12-photo session's worth of PROGRESS. Photo
 * bytes do NOT belong here: Telegram DeviceStorage caps at ~5 MB per user,
 * which a single inspection would exceed. Durable photo bytes are the job of
 * `PhotoBlobStoreCapability` below; the canonical copy always ends up in R2.
 */
export interface KeyValueStorageCapability {
  readonly isSupported: boolean;
  /** Which backend actually serves this instance, for the handoff matrix and
   *  diagnostics: DeviceStorage (9.0) → CloudStorage (6.9) → in-memory. */
  readonly backend: "device" | "cloud" | "memory";
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

/**
 * Durable local buffer for photo BYTES between shutter and R2 acknowledgement.
 *
 * Why this exists: flaky yard connectivity is the NORMAL case for a car-haul
 * driver, not an edge case. Today's capture path holds a photo only in memory
 * while a serial upload is in flight, so an app kill or a crash before the R2
 * ack loses that photo silently — the driver believes it was captured. This
 * interface makes the bytes survive until the upload is confirmed.
 *
 * R2 remains the canonical store and the destination; nothing here replaces
 * it. This is strictly the pre-ack staging buffer.
 *
 * Backends: IndexedDB on web, a native file store (expo-file-system) under
 * React Native, in-memory where neither exists. The QUEUE REDUCER that drives
 * retry/backoff lives in core/upload-queue.ts and ports unchanged — only the
 * byte-persistence backend needs a native adapter.
 *
 * `isSupported === false` means the backend is memory and bytes are NOT
 * durable, which the UI should treat as "an app kill loses in-flight photos".
 */
export interface PhotoBlobStoreCapability {
  readonly isSupported: boolean;
  readonly backend: "indexeddb" | "native-fs" | "memory";
  /** Stage bytes under a caller-owned id; resolves once durably written. */
  put(id: string, blob: Blob): Promise<void>;
  get(id: string): Promise<Blob | null>;
  /** Drop bytes after the R2 upload is acknowledged. */
  remove(id: string): Promise<void>;
  /** Ids still awaiting upload — the resume set after an app kill. */
  pendingIds(): Promise<string[]>;
}

// ── Files / sharing / links ──────────────────────────────────────────────────

export interface FileTransferCapability {
  readonly canDownload: boolean;
  readonly canShareMessage: boolean;
  /** Save a file to the device (signed BOL PDF). Resolves false when the host
   *  cannot download, so the caller can fall back to opening the URL. */
  download(url: string, fileName: string): Promise<boolean>;
  /** Share a prepared message into a Telegram chat. Resolves false when
   *  unsupported. */
  shareMessage(preparedMessageId: string): Promise<boolean>;
  /** Open an external URL (maps deep link, tel:, document). */
  openExternal(url: string): void;
}

// ── Location ─────────────────────────────────────────────────────────────────

export interface GeoPoint {
  lat: number;
  lng: number;
  accuracy?: number;
}

/**
 * OPTIONAL geo-stamping for check-in and delivery. Every flow must work fully
 * without it: a null result is a normal outcome (permission denied, old
 * client, no hardware), never an error path that blocks the driver.
 */
export interface LocationCapability {
  readonly isSupported: boolean;
  getOnce(): Promise<GeoPoint | null>;
}

// ── App lifecycle ────────────────────────────────────────────────────────────

export interface AppStateCapability {
  readonly isSupported: boolean;
  isActive(): boolean;
  /** Pause/resume the photo upload queue across background transitions. */
  subscribe(onChange: (active: boolean) => void): Unsubscribe;
}

// ── Home screen install ──────────────────────────────────────────────────────

export type HomeScreenStatus = "added" | "missed" | "unsupported" | "unknown";

export interface HomeScreenCapability {
  readonly isSupported: boolean;
  check(): Promise<HomeScreenStatus>;
  add(): void;
}

// ── Misc host affordances ────────────────────────────────────────────────────

export interface HostUiCapability {
  /** Guard against accidental swipe-to-close while capture state is dirty. */
  setClosingConfirmation(enabled: boolean): void;
  confirm(message: string): Promise<boolean>;
  /** Dismiss the keyboard when a form step completes (9.1+; no-op below). */
  hideKeyboard(): void;
}

// ── Deep links ───────────────────────────────────────────────────────────────

export interface DeepLinkCapability {
  /** Raw `startapp` payload from a t.me link, or null. Never trusted for auth
   *  — only initData is validated server-side. */
  startParam(): string | null;
}

// ── The aggregate ────────────────────────────────────────────────────────────

/**
 * Everything the UI is allowed to know about its host. Screens receive this
 * (or individual members) as props/context — they never import a platform
 * module directly, which is what keeps the React Native port to markup only.
 */
export interface TmaPlatform {
  readonly isHosted: boolean;
  readonly hostVersion: string;
  readonly hostPlatform: string;
  supports(minVersion: string): boolean;

  haptics: HapticsCapability;
  primaryAction: ActionButtonCapability;
  secondaryAction: ActionButtonCapability;
  back: BackNavigationCapability;
  theme: ThemeCapability;
  viewport: ViewportCapability;
  draftStorage: KeyValueStorageCapability;
  /** Phase 2 wires the real implementation; Phase 1 ships a memory backend. */
  photoBlobs: PhotoBlobStoreCapability;
  files: FileTransferCapability;
  location: LocationCapability;
  appState: AppStateCapability;
  homeScreen: HomeScreenCapability;
  ui: HostUiCapability;
  deepLink: DeepLinkCapability;
}
