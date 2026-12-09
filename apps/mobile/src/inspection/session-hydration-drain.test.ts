/**
 * D-2026-0909-9 / C-81, reproduced against the REAL store and the real persister.
 *
 * The inspection screen re-hydrates from the durable store whenever the loads
 * snapshot refreshes. While the upload drain writes the same store, every
 * write is a full-document read/parse/stringify/write behind a serialised
 * queue, so the store lags the driver's keystrokes. A re-hydration in that
 * window read the lagging name back into the screen's state; the native field
 * kept the typed text, and Finish signed the delivery with the regressed value.
 *
 * Case 1 drives the raw re-seed the screen used to do and shows the state
 * regress. Case 2 applies `hydrationDecision` and shows the typed name survive.
 * Storage is slowed to widen the window the device saw.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSession, loadSessionByKey, patchSession, type DurableInspectionSession } from './repository';
import { createSessionPersister } from './session-persist';
import { hydrationDecision } from './session-hydration';
import { mutateStore } from './store';
import { bindActorScope } from '@/lib/actor-scope';

bindActorScope({ userId: 'user-hydration', orgId: 'org-hydration' });

const nativeState = vi.hoisted(() => ({
  values: {} as Record<string, string>,
  fileSeq: 0,
  delayMs: 0,
}));
const runtimeModes = vi.hoisted(() => ({ cameraPreview: false, demoMode: false, phase5Qa: false }));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

vi.mock('expo-sqlite/kv-store', () => ({
  default: {
    getItem: vi.fn(async (key: string) => {
      if (nativeState.delayMs) await sleep(nativeState.delayMs);
      return nativeState.values[key] ?? null;
    }),
    setItem: vi.fn(async (key: string, value: string) => {
      if (nativeState.delayMs) await sleep(nativeState.delayMs);
      nativeState.values[key] = value;
    }),
    removeItem: vi.fn(async (key: string) => {
      delete nativeState.values[key];
    }),
  },
}));
vi.mock('@/lib/runtime-modes', () => ({ mobileRuntimeModes: runtimeModes }));
vi.mock('expo-file-system', () => {
  class Directory {
    uri: string;
    exists = true;
    constructor(...parts: (string | { uri: string })[]) {
      const [base, ...children] = parts.map((p) => (typeof p === 'string' ? p : p.uri));
      this.uri = children.length ? `${base?.replace(/\/$/, '')}/${children.join('/')}` : (base ?? '');
    }
    create() {}
    delete() {}
  }
  class File {
    uri: string;
    exists = true;
    size = 2048;
    md5: string;
    constructor(...parts: (string | { uri: string })[]) {
      const [base, ...children] = parts.map((p) => (typeof p === 'string' ? p : p.uri));
      this.uri = children.length ? `${base?.replace(/\/$/, '')}/${children.join('/')}` : (base ?? '');
      nativeState.fileSeq += 1;
      this.md5 = `digest-${nativeState.fileSeq}`;
    }
    async copy() {}
    delete() {
      this.exists = false;
    }
  }
  return { Directory, File, Paths: { document: { uri: 'document:///' } } };
});

const NAME = 'Test Consignee';

async function typeUnderDrain(applyRule: boolean) {
  nativeState.values = {};
  nativeState.delayMs = 0;
  const start = await loadSession('load-hydration', 'Delivery', 'veh-hydration');
  const ref = { current: start as DurableInspectionSession | null };
  const commit = (next: DurableInspectionSession) => {
    ref.current = next;
  };
  const persister = createSessionPersister<DurableInspectionSession>({
    read: () => {
      if (!ref.current) throw new Error('no session');
      return ref.current;
    },
    commit,
    save: (pending, patch) => patchSession(pending, patch),
  });
  let signerName = '';
  let inFlight = 0;
  const persist = (patch: Partial<DurableInspectionSession>) => {
    inFlight += 1;
    const settle = () => {
      inFlight -= 1;
    };
    const write = persister.persist(patch);
    void write.then(settle, settle);
    return write;
  };
  // Keystroke 1 lands on an idle store: the first write is fast and durable.
  signerName = NAME.slice(0, 1);
  await persist({ signerName: NAME.slice(0, 1) });
  // The upload drain then hogs the serialised store queue (each write is a
  // full-document read/parse/stringify/write) while the rest is typed.
  nativeState.delayMs = 60;
  const hog = Promise.all(
    Array.from({ length: 12 }, () =>
      mutateStore((store) => {
        const s = store.sessions[start.key];
        if (s) s.updatedAt = new Date().toISOString();
      })
    )
  );
  for (let i = 2; i <= NAME.length; i += 1) {
    signerName = NAME.slice(0, i);
    void persist({ signerName: NAME.slice(0, i) }).catch(() => undefined);
    await sleep(40);
  }
  // The loads refresh that landed right after the last keystroke re-ran the
  // screen's hydration: the store still holds keystroke 1.
  const lagging = await loadSessionByKey(start.key);
  if (lagging) {
    if (applyRule) {
      const decision = hydrationDecision({
        firstHydration: false,
        stored: { signerName: lagging.signerName, updatedAt: lagging.updatedAt },
        local: { signerName, sessionUpdatedAt: ref.current?.updatedAt ?? null, writesOutstanding: inFlight > 0 },
      });
      if (decision.commitStored) commit(lagging);
      if (decision.seedSignerName !== null) signerName = decision.seedSignerName;
    } else {
      commit(lagging);
      signerName = lagging.signerName ?? '';
    }
  }
  await hog;
  await persister.queue.current;
  const stateAtFinish = signerName;
  await persist({ signerName: signerName.trim() });
  nativeState.delayMs = 0;
  const disk = await loadSessionByKey(start.key);
  return { stateAtFinish, disk: disk?.signerName ?? null };
}

async function stalePublishThenOtherField() {
  nativeState.values = {};
  nativeState.delayMs = 0;
  const start = await loadSession('load-stale', 'Delivery', 'veh-stale');
  const ref = { current: start as DurableInspectionSession | null };
  const persister = createSessionPersister<DurableInspectionSession>({
    read: () => {
      if (!ref.current) throw new Error('no session');
      return ref.current;
    },
    commit: (next) => {
      ref.current = next;
    },
    save: (pending, patch) => patchSession(pending, patch),
  });
  await persister.persist({ signerName: NAME });
  await persister.queue.current;
  // The sync publishes the session it read from disk before the name was typed.
  const stale = await loadSessionByKey(start.key);
  if (stale) ref.current = { ...stale, signerName: '' };
  // The driver touches an unrelated field.
  await persister.persist({ odometer: 123456 });
  await persister.queue.current;
  const disk = await loadSessionByKey(start.key);
  return { signerName: disk?.signerName ?? null, odometer: disk?.odometer ?? null };
}

describe('a re-hydration during the upload drain (D-2026-0909-9, C-81)', () => {
  beforeEach(() => {
    nativeState.values = {};
  });

  it('the raw re-seed the screen used to do regresses the typed name to what the lagging store holds', async () => {
    const out = await typeUnderDrain(false);
    expect(out.stateAtFinish).not.toBe(NAME);
    expect(out.disk).toBe(out.stateAtFinish);
  }, 20000);

  it('with hydrationDecision the typed name survives the drain and reaches the store intact', async () => {
    const out = await typeUnderDrain(true);
    expect(out.stateAtFinish).toBe(NAME);
    expect(out.disk).toBe(NAME);
  }, 20000);

  it('a stale publish over the ref cannot regress a name already on disk when another field is saved', async () => {
    const out = await stalePublishThenOtherField();
    expect(out).toEqual({ signerName: NAME, odometer: 123456 });
  }, 20000);
});
