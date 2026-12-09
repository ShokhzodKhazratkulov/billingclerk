/**
 * Photo upload queue — a pure reducer.
 *
 * Flaky yard connectivity is the NORMAL case for a car-haul driver, not an edge
 * case, so this models the whole lifecycle explicitly:
 *
 *   queued → uploading → done
 *                ↓
 *             retrying → uploading → …
 *                ↓ (attempts exhausted)
 *              failed
 *
 * No React, no fetch, no timers — the caller drives effects and feeds results
 * back in. That keeps every ordering rule here testable, and the whole file
 * ports to React Native unchanged; only the transport and the byte store need
 * native adapters.
 *
 * Bytes live in PhotoBlobStoreCapability keyed by item id. This reducer tracks
 * STATE only, so a 12-photo session's progress survives an app kill without
 * pushing megabytes through a 5 MB key-value store.
 */

export type UploadStatus = "queued" | "uploading" | "retrying" | "done" | "failed";

export interface UploadItem {
  id: string;
  /** Which checklist slot this photo fills, when it fills one. */
  angle: string | null;
  status: UploadStatus;
  /** Completed attempts. Starts at 0; incremented when an attempt fails. */
  attempts: number;
  /** Server-assigned id once uploaded — the proof bytes are durable. */
  remoteId: string | null;
  /** Last failure, retained so the UI can say WHY rather than just "failed". */
  error: string | null;
}

export interface UploadQueueState {
  items: UploadItem[];
  /** Paused while the app is backgrounded (isActive 8.0+). */
  paused: boolean;
}

export type UploadAction =
  | { type: "enqueue"; id: string; angle: string | null }
  | { type: "start"; id: string }
  | { type: "succeed"; id: string; remoteId: string }
  | { type: "fail"; id: string; error: string }
  | { type: "retry"; id: string }
  | { type: "remove"; id: string }
  | { type: "setPaused"; paused: boolean };

/**
 * Attempts before a photo is parked as failed.
 *
 * Three, not one: a single dropped request in a yard is expected rather than
 * exceptional. Not unbounded, because a permanently rejected upload (bad token,
 * file too large) must eventually surface to the driver instead of spinning
 * forever and looking like progress.
 */
export const MAX_UPLOAD_ATTEMPTS = 3;

export function initialUploadQueue(): UploadQueueState {
  return { items: [], paused: false };
}

function mapItem(
  state: UploadQueueState,
  id: string,
  update: (item: UploadItem) => UploadItem
): UploadQueueState {
  let changed = false;
  const items = state.items.map((item) => {
    if (item.id !== id) return item;
    changed = true;
    return update(item);
  });
  return changed ? { ...state, items } : state;
}

export function uploadQueueReducer(
  state: UploadQueueState,
  action: UploadAction
): UploadQueueState {
  switch (action.type) {
    case "enqueue": {
      // Idempotent: re-enqueueing a known id must not create a duplicate photo.
      // Retake reuses the id deliberately, and a resumed session replays ids
      // recovered from the blob store.
      if (state.items.some((item) => item.id === action.id)) return state;
      return {
        ...state,
        items: [
          ...state.items,
          {
            id: action.id,
            angle: action.angle,
            status: "queued",
            attempts: 0,
            remoteId: null,
            error: null,
          },
        ],
      };
    }

    case "start":
      return mapItem(state, action.id, (item) =>
        // Only queued/retrying items may start. Restarting an in-flight or
        // finished upload would double-post the same bytes.
        item.status === "queued" || item.status === "retrying"
          ? { ...item, status: "uploading", error: null }
          : item
      );

    case "succeed":
      return mapItem(state, action.id, (item) => ({
        ...item,
        status: "done",
        remoteId: action.remoteId,
        error: null,
      }));

    case "fail":
      return mapItem(state, action.id, (item) => {
        const attempts = item.attempts + 1;
        return {
          ...item,
          attempts,
          error: action.error,
          status: attempts >= MAX_UPLOAD_ATTEMPTS ? "failed" : "retrying",
        };
      });

    case "retry":
      // Manual retry of a parked item resets the attempt budget: the driver has
      // taken a deliberate action (usually after moving somewhere with signal),
      // which is different from the automatic backoff that exhausted it.
      return mapItem(state, action.id, (item) =>
        item.status === "failed"
          ? { ...item, status: "queued", attempts: 0, error: null }
          : item
      );

    case "remove":
      return { ...state, items: state.items.filter((item) => item.id !== action.id) };

    case "setPaused":
      return state.paused === action.paused ? state : { ...state, paused: action.paused };

    default:
      return state;
  }
}

// ── Selectors ────────────────────────────────────────────────────────────────

/**
 * The next item to upload, or null.
 *
 * Serial by design: one re-encode plus one upload at a time keeps memory and
 * cell bandwidth sane on a phone. Returns nothing while paused or while an
 * upload is already in flight.
 */
export function nextUpload(state: UploadQueueState): UploadItem | null {
  if (state.paused) return null;
  if (state.items.some((item) => item.status === "uploading")) return null;
  return (
    state.items.find((item) => item.status === "queued" || item.status === "retrying") ?? null
  );
}

/** Uploads not yet durable — the count that must reach zero before signing. */
export function pendingCount(state: UploadQueueState): number {
  return state.items.filter(
    (item) => item.status !== "done" && item.status !== "failed"
  ).length;
}

export function failedItems(state: UploadQueueState): UploadItem[] {
  return state.items.filter((item) => item.status === "failed");
}

export function doneCount(state: UploadQueueState): number {
  return state.items.filter((item) => item.status === "done").length;
}

/**
 * Whether the capture may be signed.
 *
 * Blocks on anything still in flight: signing while a photo is uploading is how
 * a late failure becomes silent loss — the BOL says N photos, the server has
 * N-1, and nobody finds out until a damage claim. Parked failures do NOT block,
 * because the driver has already been shown them and needs a way forward; the
 * UI is responsible for making that choice explicit rather than quiet.
 */
export function canSign(state: UploadQueueState): boolean {
  return pendingCount(state) === 0;
}

/** Ids whose bytes are still needed locally. Anything else can be dropped from
 *  the blob store — done items are durable in R2, and removed items are gone. */
export function idsNeedingBytes(state: UploadQueueState): string[] {
  return state.items
    .filter((item) => item.status !== "done")
    .map((item) => item.id);
}
