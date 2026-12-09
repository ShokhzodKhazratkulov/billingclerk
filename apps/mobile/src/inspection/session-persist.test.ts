import { describe, expect, it } from 'vitest';
import { createSessionPersister } from './session-persist';

/**
 * D-2026-0909-9. On the 2026-09-09 prod smoke the delivery sign step showed
 * "Test Consignee" in the name field while the durable session — and then
 * `LoadInspection.consigneeName` on the server — held the single letter "T".
 * The two runs differed in one way: at delivery the driver typed while eight
 * evidence photos were still uploading through the same store.
 *
 * These are the two routes by which the write queue can make an OLD session
 * durable after a NEW one was already committed. Both are exercised against
 * the same fake store: a save that merges the driver-editable fields, exactly
 * as `saveSession` does.
 */

interface FakeSession {
  key: string;
  signerName: string;
  odometer: string;
  /** Not driver-editable: proof the merge, not the snapshot, reaches disk. */
  remoteId: string | null;
  updatedAt: string;
}

const FULL_NAME = 'Test Consignee';
/** One patch per keystroke, the way `onChangeText` fires them. */
const KEYSTROKES = FULL_NAME.split('').map((_, index) => FULL_NAME.slice(0, index + 1));

interface Harness {
  persist: (patch: Partial<FakeSession>) => Promise<FakeSession>;
  settle: () => Promise<void>;
  stored: () => FakeSession;
  ref: () => FakeSession;
  /** Publish a session over the ref, the way `syncCurrent`'s `onSession` does. */
  commit: (next: FakeSession) => void;
  /** The `signerName` each durable write actually carried, in order. */
  written: () => string[];
  attempts: () => number;
}

function harness(
  failure: { fromAttempt: number; attempts: number } = { fromAttempt: 0, attempts: 0 }
): Harness {
  let stored: FakeSession = {
    key: 'load:vehicle:Delivery',
    signerName: '',
    odometer: '',
    remoteId: null,
    updatedAt: 't0',
  };
  let ref: FakeSession = stored;
  let clock = 0;
  let attempt = 0;
  let remaining = failure.attempts;
  const written: string[] = [];

  const persister = createSessionPersister<FakeSession>({
    read: () => ref,
    commit: (next) => {
      ref = next;
    },
    save: async (pending, patch) => {
      attempt += 1;
      if (attempt >= failure.fromAttempt && remaining > 0) {
        remaining -= 1;
        throw new Error('database is locked');
      }
      // The store's IO, so a burst issued in one tick queues behind it.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      // The store applies ONLY the claimed patch onto what it holds, the way
      // `patchSession` does; the other fields of `pending` never reach disk.
      stored = {
        ...stored,
        ...('signerName' in patch ? { signerName: patch.signerName ?? '' } : {}),
        ...('odometer' in patch ? { odometer: patch.odometer ?? '' } : {}),
        updatedAt: pending.updatedAt,
      };
      written.push(stored.signerName);
      return stored;
    },
    now: () => `t${(clock += 1)}`,
  });

  return {
    persist: persister.persist,
    settle: async () => {
      await persister.queue.current;
    },
    stored: () => stored,
    ref: () => ref,
    commit: (next) => {
      ref = next;
    },
    written: () => written,
    attempts: () => attempt,
  };
}

/**
 * The property the whole queue exists to hold: a write may coalesce, but it may
 * never send a session OLDER than one already sent. Every durable write of a
 * monotonic burst carries a name at least as long as the one before it.
 */
function expectNeverRegresses(written: readonly string[]): void {
  const regressions = written.filter(
    (value, index) => index > 0 && value.length < written[index - 1].length
  );
  expect({ written, regressions }).toEqual({ written, regressions: [] });
}

describe('createSessionPersister', () => {
  it('persists the whole typed name when a queued write fails mid burst', async () => {
    // The first durable write meets a busy store while the whole burst is
    // coalesced behind it.
    const store = harness({ fromAttempt: 1, attempts: 1 });
    await Promise.allSettled(
      KEYSTROKES.map((value) => store.persist({ signerName: value }))
    );
    await store.settle();

    expect(store.stored().signerName).toBe(FULL_NAME);
    expect(store.ref().signerName).toBe(FULL_NAME);
    expectNeverRegresses(store.written());
  });

  it('surfaces a failed durable write without discarding the keystrokes behind it', async () => {
    // Both attempts of the first write fail: the caller must hear about it,
    // and the burst must still land through the write behind it.
    const store = harness({ fromAttempt: 1, attempts: 2 });
    const outcomes = await Promise.allSettled(
      KEYSTROKES.map((value) => store.persist({ signerName: value }))
    );
    await store.settle();

    const refusals = outcomes.filter((outcome) => outcome.status === 'rejected');
    expect(refusals.length).toBeGreaterThan(0);
    for (const refusal of refusals) {
      expect((refusal as PromiseRejectedResult).reason).toBeInstanceOf(Error);
      expect(((refusal as PromiseRejectedResult).reason as Error).message).toBe(
        'database is locked'
      );
    }
    expect(store.stored().signerName).toBe(FULL_NAME);
    expectNeverRegresses(store.written());
  });

  it('retries a write whose store was momentarily busy, so a lone keystroke is not stranded', async () => {
    // Nothing is queued behind the last write of a burst, so nothing else can
    // re-apply its patch: the write itself has to.
    const store = harness({ fromAttempt: 1, attempts: 1 });
    const saved = await store.persist({ signerName: FULL_NAME });
    await store.settle();

    expect(saved.signerName).toBe(FULL_NAME);
    expect(store.stored().signerName).toBe(FULL_NAME);
  });

  it('re-applies the typed name when a concurrent writer publishes a session read from disk', async () => {
    // The route with no failure at all: the sync drains an evidence upload,
    // reads the session from disk (signerName "T", the only keystroke durable
    // when it read) and publishes it over the ref while the driver keeps
    // typing. Every write queued behind that commit used to send "T".
    const store = harness();
    void store.persist({ signerName: KEYSTROKES[0] });
    await store.settle();
    const fromDisk = store.stored();
    expect(fromDisk.signerName).toBe('T');

    const pending = KEYSTROKES.slice(1).map((value) =>
      store.persist({ signerName: value })
    );
    store.commit({ ...fromDisk, remoteId: 'evidence-remote-1' });
    await Promise.allSettled(pending);
    await store.settle();

    expect(store.stored().signerName).toBe(FULL_NAME);
    expect(store.ref().signerName).toBe(FULL_NAME);
    expectNeverRegresses(store.written());
  });

  it('re-applies a patch whose write failed instead of losing the field it carried', async () => {
    const store = harness({ fromAttempt: 1, attempts: 2 });
    await store.persist({ odometer: '123456' }).catch(() => undefined);
    await store.persist({ signerName: FULL_NAME });
    await store.settle();

    expect(store.stored().odometer).toBe('123456');
    expect(store.stored().signerName).toBe(FULL_NAME);
  });

  it('a stale publish over the ref cannot regress a field that already reached the store', async () => {
    const h = harness();
    await h.persist({ signerName: FULL_NAME });
    await h.settle();
    expect(h.stored().signerName).toBe(FULL_NAME);
    // The sync publishes the session it read from disk before the burst.
    h.commit({ ...h.ref(), signerName: '' });
    // The driver touches an unrelated field; only that field may be written.
    await h.persist({ odometer: '123456' });
    await h.settle();
    expect(h.stored()).toMatchObject({ signerName: FULL_NAME, odometer: '123456' });
    expectNeverRegresses(h.written());
  });

  it('does not retry a failed write that has a keystroke queued behind it; the next write carries the field', async () => {
    const h = harness({ fromAttempt: 1, attempts: 1 });
    const first = h.persist({ signerName: 'T' }).catch(() => undefined);
    // The first write has claimed its patch and is in the store's IO when the
    // next keystroke lands, so that keystroke is queued BEHIND it, not coalesced.
    await Promise.resolve();
    const second = h.persist({ signerName: 'Te' });
    await Promise.all([first, second]);
    await h.settle();
    expect(h.stored().signerName).toBe('Te');
    // one failed attempt for the first write, one successful write for the second
    expect(h.attempts()).toBe(2);
  });

  it('persists the last value of a clean burst and never sends a stale one', async () => {
    const store = harness();
    await Promise.all(KEYSTROKES.map((value) => store.persist({ signerName: value })));
    await store.settle();

    expect(store.stored().signerName).toBe(FULL_NAME);
    expect(store.ref().signerName).toBe(FULL_NAME);
    expect(store.written().length).toBeGreaterThan(0);
    expect(store.written().at(-1)).toBe(FULL_NAME);
    expectNeverRegresses(store.written());
  });
});
