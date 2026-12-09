/**
 * THE DURABLE-PER-KEYSTROKE WRITE QUEUE.
 *
 * Extracted from `screens/inspection-screen.tsx` for one reason: the screen is
 * a `.tsx` in a package whose vitest environment is `node` and whose collector
 * takes `*.test.ts` only, so nothing in it could ever be tested. The decision
 * this module makes — which session bytes reach disk after a burst of typing
 * that overlaps a concurrent writer — is the decision that put the single
 * letter "T" on a delivery bill of lading (D-2026-0909-9), so it lives here
 * beside a test instead.
 */

/** The screen's `persistenceQueue` ref, kept in the shape a `useRef` produces. */
export interface SessionPersistQueue {
  current: Promise<void>;
}

export interface SessionPersisterPorts<S extends { updatedAt: string }> {
  /**
   * The session the next patch applies to. The screen passes
   * `() => sessionRef.current ?? session`, so this never returns null.
   */
  read: () => S;
  /** Publish a session to the screen's ref AND its React state, in that order. */
  commit: (next: S) => void;
  /** The durable write. Must be idempotent for the same input: it is retried. */
  /**
   * Write the CLAIMED patch onto the stored session. The full pending session is
   * handed over for callers that need its identity; the store must apply only
   * `patch`, never the other fields of `session`, or a stale publish over the
   * in-memory ref would re-send every driver-editable field it regressed
   * (review finding, fix wave 4b).
   */
  save: (session: S, patch: Partial<S>) => Promise<S>;
  /** Injected by the test only; the screen takes the wall clock. */
  now?: () => string;
}

export interface SessionPersister<S extends { updatedAt: string }> {
  /**
   * The queue every other store-touching operation on the screen awaits before
   * it reads the session, so a photo, a removed mark or a feedback answer never
   * races a half-written keystroke.
   */
  queue: SessionPersistQueue;
  /** Optimistically commit `patch`, then write the session to disk. */
  persist: (patch: Partial<S>) => Promise<S>;
}

/**
 * Whether `claimed` still has anything to say about `base`.
 *
 * A queued write normally finds every patch it is carrying already present in
 * the ref (the optimistic commit put them there), and re-committing an
 * identical object would only cost a render. It is the ABNORMAL case this
 * question exists for: something else — a sync publishing the session it read
 * from disk, a focus effect re-seeding from storage — committed over the ref
 * between the optimistic commit and this write, and the ref no longer carries
 * the driver's typing.
 */
function outstandingAgainst<S extends { updatedAt: string }>(
  base: S,
  claimed: Partial<S>
): boolean {
  return Object.entries(claimed).some(
    ([field, value]) => !Object.is(base[field as keyof S], value)
  );
}

export function createSessionPersister<S extends { updatedAt: string }>(
  ports: SessionPersisterPorts<S>
): SessionPersister<S> {
  const now = ports.now ?? (() => new Date().toISOString());
  const queue: SessionPersistQueue = { current: Promise.resolve() };
  /**
   * Every patch that has been committed optimistically but is not yet DURABLE,
   * coalesced last-writer-wins per field — which is exactly what applying them
   * in order would produce, without an unbounded list.
   *
   * A write CLAIMS this set and clears it; only a write that actually landed
   * leaves it cleared. A write that failed puts its claim back UNDER anything
   * typed since, so the next write carries both and nothing the driver typed is
   * dropped on the floor.
   */
  let outstanding: Partial<S> = {};

  const persist = async (patch: Partial<S>): Promise<S> => {
    outstanding = { ...outstanding, ...patch };
    const optimistic = { ...ports.read(), ...patch, updatedAt: now() };
    ports.commit(optimistic);
    let result = optimistic;
    const write = queue.current.then(async () => {
      // Read BEFORE claiming: a read that refuses (no session yet) must not
      // consume the outstanding set on its way out.
      const base = ports.read();
      const claimed = outstanding;
      outstanding = {};
      /**
       * THE DEFECT. This used to be a bare `sessionRef.current` — the queued
       * write re-read the ref and sent whatever it found, which means it did
       * not carry its own patch. Any commit landing in the gap (a sync
       * publishing a session it read from disk one keystroke ago) silently
       * un-typed the name, and every write behind it then persisted the stale
       * value. The write now re-applies what it is carrying.
       */
      const pending = outstandingAgainst(base, claimed)
        ? { ...base, ...claimed, updatedAt: now() }
        : base;
      if (pending !== base) ports.commit(pending);
      // A write whose patches were all coalesced into an earlier claim has
      // nothing to save; skipping it keeps the retry accounting honest.
      if (Object.keys(claimed).length === 0 && pending === base) {
        result = ports.read();
        return;
      }
      try {
        const saved = await ports.save(pending, claimed).catch(async (cause: unknown) => {
          // Only a write with NOTHING typed behind it retries: a later write
          // re-applies the claim itself, and a blind second attempt would only
          // double the failed-write latency every other handler awaits.
          if (Object.keys(outstanding).length > 0) throw cause;
          return ports.save(pending, claimed);
        });
        if (ports.read() === pending) ports.commit(saved);
        result = ports.read();
      } catch (cause) {
        /**
         * NO REVERT. The old code committed the session as it stood when
         * `persist` was CALLED, which on a fast burst is many keystrokes older
         * than the ref — and the next queued write then read that ref and made
         * the stale value durable. The ref stays at the latest optimistic state
         * and the claim goes back on the outstanding set; the caller still sees
         * the error, because a keystroke that did not reach disk is worth
         * saying out loud.
         */
        outstanding = { ...claimed, ...outstanding };
        throw cause;
      }
    });
    queue.current = write.catch(() => undefined);
    await write;
    return result;
  };

  return { queue, persist };
}

/**
 * One retry, because the last write of a burst has nothing queued behind it to
 * re-apply its patch: if it fails, the driver's last keystrokes are only in
 * memory. `save` merges driver-editable fields onto the stored session, so
 * writing the same session twice is the same as writing it once.
 */
