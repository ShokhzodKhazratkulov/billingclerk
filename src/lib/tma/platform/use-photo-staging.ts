"use client";

/**
 * React binding between the capture UI and durable photo staging.
 *
 * Keeps the bytes of an in-flight photo in the blob store until the server
 * acknowledges it, so an app kill or a crash mid-upload does not lose a shot the
 * driver believes they took. The retry POLICY lives in core/upload-queue.ts;
 * this hook only performs effects and reports state.
 */

import * as React from "react";
import { useTmaPlatform } from "@/lib/tma/platform/provider";
import { pruneTo } from "@/lib/tma/platform/indexeddb-photo-store";
import {
  idsNeedingBytes,
  initialUploadQueue,
  uploadQueueReducer,
  type UploadItem,
} from "@/lib/tma/core/upload-queue";

export interface StagedUpload {
  id: string;
  blob: Blob;
  angle: string | null;
}

export interface PhotoStaging {
  /** Durable on this device? False means an app kill loses in-flight bytes. */
  durable: boolean;
  /** Stage bytes before the first upload attempt. */
  stage(id: string, blob: Blob, angle: string | null): Promise<void>;
  /** Drop bytes once the server has them. */
  release(id: string): Promise<void>;
  /** Bytes recovered from a previous session, if any. */
  recovered: StagedUpload[];
  /** Items still awaiting upload, for the UI's pending count. */
  pending: UploadItem[];
  /** True while the host is backgrounded and uploads are held. */
  paused: boolean;
}

/**
 * Stage photo bytes and expose anything left over from a previous session.
 *
 * Recovery is offered, never automatic: silently re-uploading photos from a
 * session the driver may have abandoned could attach shots to the wrong
 * inspection. The caller decides what to do with `recovered`.
 */
export function usePhotoStaging(): PhotoStaging {
  const platform = useTmaPlatform();
  const [queue, dispatch] = React.useReducer(uploadQueueReducer, undefined, initialUploadQueue);
  const [recovered, setRecovered] = React.useState<StagedUpload[]>([]);

  const store = platform.photoBlobs;
  const durable = store.isSupported;

  // Pause the queue while the app is backgrounded (isActive, 8.0+). On clients
  // without it the capability reports active, so uploads keep running — a
  // wasted retry costs far less than a stalled queue.
  React.useEffect(() => {
    return platform.appState.subscribe((active) => {
      dispatch({ type: "setPaused", paused: !active });
    });
  }, [platform]);

  // Surface bytes stranded by a previous session exactly once on mount.
  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      const ids = await store.pendingIds();
      if (cancelled || ids.length === 0) return;
      const found: Array<StagedUpload | null> = await Promise.all(
        ids.map(async (id): Promise<StagedUpload | null> => {
          const blob = await store.get(id);
          return blob ? { id, blob, angle: null } : null;
        })
      );
      if (!cancelled) setRecovered(found.filter((item): item is StagedUpload => item !== null));
    })();
    return () => {
      cancelled = true;
    };
  }, [store]);

  const stage = React.useCallback(
    async (id: string, blob: Blob, angle: string | null) => {
      dispatch({ type: "enqueue", id, angle });
      dispatch({ type: "start", id });
      await store.put(id, blob);
    },
    [store]
  );

  const release = React.useCallback(
    async (id: string) => {
      dispatch({ type: "succeed", id, remoteId: id });
      await store.remove(id);
    },
    [store]
  );

  // Keep the blob store in step with the queue so a device does not accumulate
  // every photo a driver has ever taken; IndexedDB has no cap to evict them.
  React.useEffect(() => {
    const needed = idsNeedingBytes(queue);
    if (queue.items.length === 0) return;
    void pruneTo(store, needed);
  }, [queue, store]);

  return {
    durable,
    stage,
    release,
    recovered,
    pending: queue.items.filter(
      (item) => item.status !== "done" && item.status !== "failed"
    ),
    paused: queue.paused,
  };
}
