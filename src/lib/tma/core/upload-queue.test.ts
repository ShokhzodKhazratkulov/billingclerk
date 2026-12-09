import { describe, expect, it } from "vitest";
import {
  canSign,
  doneCount,
  failedItems,
  idsNeedingBytes,
  initialUploadQueue,
  MAX_UPLOAD_ATTEMPTS,
  nextUpload,
  pendingCount,
  uploadQueueReducer,
  type UploadAction,
  type UploadQueueState,
} from "@/lib/tma/core/upload-queue";

function run(state: UploadQueueState, ...actions: UploadAction[]): UploadQueueState {
  return actions.reduce(uploadQueueReducer, state);
}

const empty = initialUploadQueue();

describe("enqueue", () => {
  it("adds a queued item", () => {
    const state = run(empty, { type: "enqueue", id: "p1", angle: "front" });
    expect(state.items).toHaveLength(1);
    expect(state.items[0]).toMatchObject({
      id: "p1",
      angle: "front",
      status: "queued",
      attempts: 0,
      remoteId: null,
    });
  });

  it("is idempotent so a retake or a resumed session cannot duplicate a photo", () => {
    const state = run(
      empty,
      { type: "enqueue", id: "p1", angle: "front" },
      { type: "enqueue", id: "p1", angle: "front" }
    );
    expect(state.items).toHaveLength(1);
  });
});

describe("upload lifecycle", () => {
  const queued = run(empty, { type: "enqueue", id: "p1", angle: "rear" });

  it("moves queued → uploading → done", () => {
    const state = run(
      queued,
      { type: "start", id: "p1" },
      { type: "succeed", id: "p1", remoteId: "r-99" }
    );
    expect(state.items[0].status).toBe("done");
    expect(state.items[0].remoteId).toBe("r-99");
    expect(doneCount(state)).toBe(1);
  });

  it("retries on failure until the attempt budget is spent", () => {
    let state = run(queued, { type: "start", id: "p1" }, { type: "fail", id: "p1", error: "net" });
    expect(state.items[0].status).toBe("retrying");
    expect(state.items[0].attempts).toBe(1);
    expect(state.items[0].error).toBe("net");

    for (let attempt = 1; attempt < MAX_UPLOAD_ATTEMPTS; attempt += 1) {
      state = run(state, { type: "start", id: "p1" }, { type: "fail", id: "p1", error: "net" });
    }

    expect(state.items[0].attempts).toBe(MAX_UPLOAD_ATTEMPTS);
    expect(state.items[0].status).toBe("failed");
    expect(failedItems(state)).toHaveLength(1);
  });

  it("clears the stale error when an attempt starts", () => {
    const state = run(
      queued,
      { type: "start", id: "p1" },
      { type: "fail", id: "p1", error: "net" },
      { type: "start", id: "p1" }
    );
    expect(state.items[0].status).toBe("uploading");
    expect(state.items[0].error).toBeNull();
  });

  it("refuses to restart an in-flight or finished upload", () => {
    // Double-starting would post the same bytes twice.
    const uploading = run(queued, { type: "start", id: "p1" });
    expect(run(uploading, { type: "start", id: "p1" }).items[0].status).toBe("uploading");

    const done = run(uploading, { type: "succeed", id: "p1", remoteId: "r-1" });
    expect(run(done, { type: "start", id: "p1" }).items[0].status).toBe("done");
  });

  it("resets the attempt budget on a manual retry", () => {
    // A driver tapping retry has usually moved somewhere with signal — that is
    // a different situation from the automatic backoff that exhausted it.
    let state = queued;
    for (let attempt = 0; attempt < MAX_UPLOAD_ATTEMPTS; attempt += 1) {
      state = run(state, { type: "start", id: "p1" }, { type: "fail", id: "p1", error: "net" });
    }
    expect(state.items[0].status).toBe("failed");

    const retried = run(state, { type: "retry", id: "p1" });
    expect(retried.items[0]).toMatchObject({ status: "queued", attempts: 0, error: null });
  });

  it("ignores retry on an item that has not failed", () => {
    const uploading = run(queued, { type: "start", id: "p1" });
    expect(run(uploading, { type: "retry", id: "p1" }).items[0].status).toBe("uploading");
  });
});

describe("nextUpload", () => {
  it("serialises uploads — nothing new starts while one is in flight", () => {
    const state = run(
      empty,
      { type: "enqueue", id: "p1", angle: "front" },
      { type: "enqueue", id: "p2", angle: "rear" },
      { type: "start", id: "p1" }
    );
    expect(nextUpload(state)).toBeNull();
  });

  it("hands back the next queued item once the previous finishes", () => {
    const state = run(
      empty,
      { type: "enqueue", id: "p1", angle: "front" },
      { type: "enqueue", id: "p2", angle: "rear" },
      { type: "start", id: "p1" },
      { type: "succeed", id: "p1", remoteId: "r-1" }
    );
    expect(nextUpload(state)?.id).toBe("p2");
  });

  it("picks up retrying items as well as queued ones", () => {
    const state = run(
      empty,
      { type: "enqueue", id: "p1", angle: "front" },
      { type: "start", id: "p1" },
      { type: "fail", id: "p1", error: "net" }
    );
    expect(nextUpload(state)?.id).toBe("p1");
  });

  it("stops while paused and resumes afterwards", () => {
    const state = run(
      empty,
      { type: "enqueue", id: "p1", angle: "front" },
      { type: "setPaused", paused: true }
    );
    expect(nextUpload(state)).toBeNull();
    expect(nextUpload(run(state, { type: "setPaused", paused: false }))?.id).toBe("p1");
  });

  it("never returns a parked failure — those need an explicit retry", () => {
    let state = run(empty, { type: "enqueue", id: "p1", angle: "front" });
    for (let attempt = 0; attempt < MAX_UPLOAD_ATTEMPTS; attempt += 1) {
      state = run(state, { type: "start", id: "p1" }, { type: "fail", id: "p1", error: "net" });
    }
    expect(nextUpload(state)).toBeNull();
  });
});

describe("canSign", () => {
  it("blocks while any upload is still in flight", () => {
    // Signing mid-upload is how a late failure becomes silent loss: the BOL
    // claims N photos and the server holds N-1.
    const state = run(
      empty,
      { type: "enqueue", id: "p1", angle: "front" },
      { type: "start", id: "p1" }
    );
    expect(canSign(state)).toBe(false);
    expect(pendingCount(state)).toBe(1);
  });

  it("allows signing once everything is durable", () => {
    const state = run(
      empty,
      { type: "enqueue", id: "p1", angle: "front" },
      { type: "start", id: "p1" },
      { type: "succeed", id: "p1", remoteId: "r-1" }
    );
    expect(canSign(state)).toBe(true);
  });

  it("does not block on a parked failure the driver has already seen", () => {
    let state = run(empty, { type: "enqueue", id: "p1", angle: "front" });
    for (let attempt = 0; attempt < MAX_UPLOAD_ATTEMPTS; attempt += 1) {
      state = run(state, { type: "start", id: "p1" }, { type: "fail", id: "p1", error: "net" });
    }
    expect(canSign(state)).toBe(true);
  });

  it("allows signing on an empty queue", () => {
    expect(canSign(empty)).toBe(true);
  });
});

describe("idsNeedingBytes", () => {
  it("keeps bytes until the upload is acknowledged", () => {
    const state = run(
      empty,
      { type: "enqueue", id: "p1", angle: "front" },
      { type: "enqueue", id: "p2", angle: "rear" },
      { type: "start", id: "p1" },
      { type: "succeed", id: "p1", remoteId: "r-1" }
    );
    // p1 is durable in R2; p2's bytes are still the only copy.
    expect(idsNeedingBytes(state)).toEqual(["p2"]);
  });
});

describe("remove and pause", () => {
  it("drops an item entirely", () => {
    const state = run(
      empty,
      { type: "enqueue", id: "p1", angle: "front" },
      { type: "remove", id: "p1" }
    );
    expect(state.items).toHaveLength(0);
  });

  it("returns the same state object when pausing changes nothing", () => {
    const state = run(empty, { type: "setPaused", paused: false });
    expect(state).toBe(empty);
  });

  it("ignores actions for unknown ids", () => {
    const state = run(empty, { type: "enqueue", id: "p1", angle: null });
    expect(run(state, { type: "succeed", id: "ghost", remoteId: "r" })).toBe(state);
    expect(run(state, { type: "fail", id: "ghost", error: "x" })).toBe(state);
  });

  it("ignores an unknown action", () => {
    expect(uploadQueueReducer(empty, { type: "nope" } as never)).toBe(empty);
  });
});
