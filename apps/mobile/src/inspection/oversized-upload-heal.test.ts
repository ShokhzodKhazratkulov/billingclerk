/**
 * The 413 heal's ORCHESTRATION — which outcomes requeue, which ones keep the
 * exactly-once marker, and what happens to the two files.
 *
 * `oversized-upload-recovery.test.ts` pins the store half. This pins the
 * decision the store half can no longer make for itself: the re-encode now
 * answers with a discriminated outcome, and picking the wrong branch is the
 * defect this file exists to catch. Requeueing on a FAILED re-encode stamps
 * `refusalResumedAt`, which is exactly-once and durable, so on a device whose
 * manipulator reliably OOMs it is spent for nothing and every vehicle is
 * permanently unsignable under the build that advertises the fix.
 *
 * IMPORT BAN, HONOURED. `oversized-upload-heal.ts` documents that no test may
 * load it, because it reaches `expo-image-manipulator` through
 * `photo-downscale.ts` and that package calls `requireNativeModule` at import
 * time with no native host under plain Node. The ban is on the NATIVE module,
 * not on the orchestration: `./photo-downscale` is replaced by a factory mock
 * here, so the real module is never evaluated and nothing native is touched —
 * the same technique `test/maplibre-link.test.ts` already uses. Its other two
 * imports are `expo-file-system` (mocked below) and the store half (pure).
 * Adding a native import to this module will fail this suite loudly, which is
 * the right direction.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listSessionCommands, loadSessionByKey } from './repository';
import { healOversizedEvidenceUploads } from './oversized-upload-heal';
import type { OversizedHealResult } from './photo-downscale';
import { actorScopedKey, bindActorScope } from '@/lib/actor-scope';

// The durable stores are per-actor (src/lib/actor-scope.ts). A suite that
// touches one has to say which signed-in actor it runs as, and address the
// document by the SCOPED key the store actually writes.
const ACTOR_UNDER_TEST = { userId: 'user-under-test', orgId: 'org-under-test' };
bindActorScope(ACTOR_UNDER_TEST);
const OFFLINE_STORE_KEY = actorScopedKey('billingclerk.offline.store.v2', ACTOR_UNDER_TEST);

const nativeState = vi.hoisted(() => ({
  values: {} as Record<string, string>,
  /** Uris the fake filesystem still holds, and the md5 each reads back as. */
  files: new Map<string, string>(),
  /** Byte size the fake filesystem reports per uri — the stamped-revive size
   *  probe reads this without a decode. Unset = size reads null. */
  sizes: new Map<string, number>(),
  /** Queued answers for `reencodeOversizedToSibling`, by source uri. */
  heals: new Map<string, OversizedHealResult>(),
  /** Every uri the re-encode was actually asked about, in order. */
  attempted: [] as string[],
  /** When set, the fake re-encode blocks on it — lets a test hold a heal open
   *  and start a second one while the first is still mid-decode. */
  gate: null as Promise<void> | null,
}));

vi.mock('expo-sqlite/kv-store', () => ({
  default: {
    getItem: vi.fn(async (key: string) => nativeState.values[key] ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      nativeState.values[key] = value;
    }),
    removeItem: vi.fn(async (key: string) => {
      delete nativeState.values[key];
    }),
  },
}));
vi.mock('@/lib/runtime-modes', () => ({
  mobileRuntimeModes: { cameraPreview: false, demoMode: false, phase5Qa: false },
}));
vi.mock('expo-file-system', () => {
  class Directory {
    uri = '';
    exists = true;
    create() {}
    delete() {}
  }
  class File {
    uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    get exists() {
      return nativeState.files.has(this.uri);
    }
    get md5() {
      return nativeState.files.get(this.uri) ?? null;
    }
    get size() {
      return nativeState.sizes.get(this.uri) ?? null;
    }
    async copy() {}
    delete() {
      nativeState.files.delete(this.uri);
    }
  }
  return { Directory, File, Paths: { document: { uri: 'document:///' } } };
});
vi.mock('./photo-downscale', () => ({
  reencodeOversizedToSibling: vi.fn(async (fileUri: string) => {
    nativeState.attempted.push(fileUri);
    if (nativeState.gate) await nativeState.gate;
    return nativeState.heals.get(fileUri) ?? { outcome: 'failed' };
  }),
}));

const SESSION_KEY = 'load-1:vehicle-1:Pickup';

/**
 * A FRESH uri per test, on purpose. The failed-uri set is module-level and
 * process-lifetime by design — that is the whole point of it — so it survives
 * `beforeEach` and one test's failure would otherwise silently skip the next
 * test's photo and make its assertion pass for the wrong reason.
 *
 * No `inspection-evidence/` marker, so `normalizeSession` leaves the uri alone
 * and the assertions below can name it exactly.
 */
let photoIndex = 0;
function freshUris(): { original: string; healed: string } {
  photoIndex += 1;
  return {
    original: `file:///photos/photo-${photoIndex}.jpg`,
    healed: `file:///photos/photo-${photoIndex}-healed.jpg`,
  };
}

/**
 * The command id under test, fresh per seed for the SAME reason the uris are.
 *
 * The stamped-revive bound is a module-level set of command ids and it is
 * process-lifetime by design, so a shared `cmd-1` would let one test's revive
 * silently suppress the next test's and make its assertion pass for the wrong
 * reason. `photoCommand()` reads this rather than a literal.
 */
let currentCommandId = 'cmd-1';

function seedWedgedPhoto(
  original: string,
  commandOverrides: Record<string, unknown> = {}
): void {
  nativeState.values[OFFLINE_STORE_KEY] = JSON.stringify({
    version: 2,
    sessions: {
      [SESSION_KEY]: {
        key: SESSION_KEY,
        loadId: 'load-1',
        vehicleId: 'vehicle-1',
        phase: 'Pickup',
        token: 'token-1',
        inspectionId: 'inspection-1',
        signerName: null,
        signatures: {},
        evidence: [
          {
            id: 'photo-1',
            angle: 'front',
            localUri: original,
            status: 'blocked',
            attempts: 2,
            remoteId: null,
            error: 'Request failed (413)',
            digest: 'digest-full-resolution',
            bytes: 9_400_000,
            conditionMarkId: null,
          },
        ],
        damages: [],
        updatedAt: '2026-08-01T12:00:00.000Z',
      },
    },
    commands: {
      'a:upload-evidence:photo-1': {
        id: currentCommandId,
        sessionKey: SESSION_KEY,
        kind: 'upload-evidence',
        entityId: 'photo-1',
        requestId: 'ios-upload-evidence-cmd-1',
        status: 'blocked',
        attempts: 2,
        nextAttemptAt: null,
        errorCode: 'http_413',
        error: 'Request failed (413)',
        resultId: null,
        createdAt: '2026-08-01T12:00:00.000Z',
        updatedAt: '2026-08-01T12:00:00.000Z',
        completedAt: null,
        ...commandOverrides,
      },
    },
  });
}

async function photoCommand() {
  const commands = await listSessionCommands(SESSION_KEY);
  return commands.find((command) => command.id === currentCommandId) ?? null;
}

/** Seed one wedged photo on a uri no earlier test has poisoned. */
function wedgeOnePhoto(
  commandOverrides: Record<string, unknown> = {}
): { original: string; healed: string } {
  const uris = freshUris();
  currentCommandId = `cmd-${photoIndex}`;
  nativeState.files.set(uris.original, 'digest-full-resolution');
  nativeState.files.set(uris.healed, 'digest-downscaled');
  nativeState.sizes.set(uris.original, 9_400_000);
  nativeState.sizes.set(uris.healed, 412_000);
  seedWedgedPhoto(uris.original, commandOverrides);
  return uris;
}

beforeEach(() => {
  nativeState.values = {};
  nativeState.files = new Map();
  nativeState.sizes = new Map();
  nativeState.heals = new Map();
  nativeState.attempted = [];
  nativeState.gate = null;
});

describe('two sync passes overlapping', () => {
  it('COALESCES into one run rather than racing over the same sibling file', async () => {
    // The heal is kicked un-awaited on EVERY pass, and passes fire on mount,
    // foreground, network flip and retry tick — so a driver foregrounding
    // while the launch pass is still decoding starts a second one. Two loops
    // over the same wedged list both write the SAME derived sibling path, and
    // `copy(…, { overwrite: true })` is delete-then-copy: once the first loop
    // has requeued, the store ADDRESSES that sibling, and the second loop's
    // copy deletes and rewrites a committed address. A kill mid-write leaves a
    // truncated JPEG where the store already trusts a whole photo — the P1
    // window, one level down.
    const { original, healed } = wedgeOnePhoto();
    nativeState.heals.set(original, {
      outcome: 'reencoded',
      uri: healed,
      bytes: 412_000,
    });
    let release!: () => void;
    nativeState.gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    // Started while the first is provably still inside the re-encode.
    const first = healOversizedEvidenceUploads();
    const second = healOversizedEvidenceUploads();
    release();
    const counts = await Promise.all([first, second]);

    expect(nativeState.attempted).toEqual([original]);
    // The joiner gets the real answer, not a zero — so its own `onHealed`
    // still fires and the requeued command still gets a drain.
    expect(counts).toEqual([1, 1]);
  });
});

describe('a re-encode that produced a sibling file', () => {
  it('requeues at the NEW address and drops the superseded original', async () => {
    const { original, healed } = wedgeOnePhoto();
    nativeState.heals.set(original, {
      outcome: 'reencoded',
      uri: healed,
      bytes: 412_000,
    });

    await expect(healOversizedEvidenceUploads()).resolves.toBe(1);

    const session = await loadSessionByKey(SESSION_KEY);
    expect(session?.evidence[0]).toMatchObject({
      status: 'queued',
      localUri: healed,
      bytes: 412_000,
      // Recomputed against the file that will actually be uploaded.
      digest: 'digest-downscaled',
    });
    // Deleted only AFTER the store committed the new address, so no window
    // exists in which the record points at a file that is gone.
    expect(nativeState.files.has(original)).toBe(false);
    expect(nativeState.files.has(healed)).toBe(true);
  });
});

describe('a file that was already under the threshold', () => {
  it('requeues with the address and facts untouched', async () => {
    // The 413 predates the capture-time downscale, or an earlier pass already
    // shrank it. Skipping this would leave a healthy inspection permanently
    // unsignable to avoid one request that would succeed.
    const { original } = wedgeOnePhoto();
    nativeState.heals.set(original, { outcome: 'under-threshold', bytes: 800_000 });

    await expect(healOversizedEvidenceUploads()).resolves.toBe(1);

    const session = await loadSessionByKey(SESSION_KEY);
    expect(session?.evidence[0]).toMatchObject({
      status: 'queued',
      localUri: original,
      bytes: 9_400_000,
    });
    expect(nativeState.files.has(original)).toBe(true);
  });
});

describe('a re-encode that failed', () => {
  it('PRESERVES the exactly-once marker: no requeue, no stamp, still blocked', async () => {
    // The P2 defect. `refusalResumedAt` can be spent exactly once per command
    // and there is no retire path, so stamping it for a re-encode that OOMed
    // burns the driver's only chance at this photo — and with it the vehicle,
    // because `nextEligibleCommand`'s `uploadsDone` barrier holds save/sign/
    // confirm shut while any upload command is unfinished.
    const { original } = wedgeOnePhoto();
    nativeState.heals.set(original, { outcome: 'failed' });

    await expect(healOversizedEvidenceUploads()).resolves.toBe(0);

    const command = await photoCommand();
    expect(command?.status).toBe('blocked');
    expect(command?.refusalResumedAt).toBeNull();
    expect(command?.errorCode).toBe('http_413');
  });

  it('keeps the marker for a missing file too', async () => {
    // A wedge this client cannot fix either way, but the token is worth more
    // held than spent: a future build with a retire path can still use it.
    const { original } = wedgeOnePhoto();
    nativeState.heals.set(original, { outcome: 'missing' });

    await expect(healOversizedEvidenceUploads()).resolves.toBe(0);

    const command = await photoCommand();
    expect(command?.status).toBe('blocked');
    expect(command?.refusalResumedAt).toBeNull();
  });

  it('retries a failed uri once per LAUNCH, not once per sync pass', async () => {
    // The heal now runs on EVERY pass — that is what lets a mid-session
    // fallback capture heal without a force-quit — so a device whose
    // manipulator reliably fails would otherwise re-decode a full-resolution
    // JPEG on every foreground, network flip and retry tick. Nothing is
    // uploaded on this path, so the cost is battery and OOM risk, not radio.
    const { original } = wedgeOnePhoto();
    nativeState.heals.set(original, { outcome: 'failed' });

    await healOversizedEvidenceUploads();
    await healOversizedEvidenceUploads();
    await healOversizedEvidenceUploads();

    expect(nativeState.attempted).toEqual([original]);
  });
});

describe('the connection-reset disguise of the same 413', () => {
  it('re-encodes and requeues a RETRYABLE network_unreachable whose file is oversized', async () => {
    // The edge resets the socket mid-body instead of answering 413, so the
    // client recorded "offline" and the drain re-sent the same 9.4MB file on
    // every pass — forever, and with no server-side trace. Measured live
    // 2026-08-17: sync taps produced zero function invocations while every
    // photo in the grid showed FAILED.
    const { original, healed } = wedgeOnePhoto({
      status: 'retryable',
      errorCode: 'network_unreachable',
      error: 'Network request failed',
      nextAttemptAt: '2026-08-01T12:05:00.000Z',
    });
    nativeState.heals.set(original, {
      outcome: 'reencoded',
      uri: healed,
      bytes: 412_000,
    });

    await expect(healOversizedEvidenceUploads()).resolves.toBe(1);

    const session = await loadSessionByKey(SESSION_KEY);
    expect(session?.evidence[0]).toMatchObject({ status: 'queued', localUri: healed });
    const command = await photoCommand();
    // Null, not the old backoff: a future nextAttemptAt fails `isDue` and the
    // command would sit unselected until something else armed the timer.
    expect(command?.nextAttemptAt).toBeNull();
  });

  it('LEAVES a retryable alone when its file is already small — that is real offline', async () => {
    // A driver in a dead zone must keep the drain's backoff. Requeueing here
    // would spend the exactly-once token on a command that was never wedged.
    const { original } = wedgeOnePhoto({
      status: 'retryable',
      errorCode: 'network_unreachable',
      nextAttemptAt: '2026-08-01T12:05:00.000Z',
    });
    nativeState.heals.set(original, { outcome: 'under-threshold', bytes: 300_000 });

    await expect(healOversizedEvidenceUploads()).resolves.toBe(0);

    const command = await photoCommand();
    expect(command?.status).toBe('retryable');
    expect(command?.refusalResumedAt).toBeNull();
    expect(command?.nextAttemptAt).toBe('2026-08-01T12:05:00.000Z');
  });
});

describe('a command whose exactly-once token is already spent', () => {
  it('gives a SMALL file one more chance — the probe that re-blocked is not the end', async () => {
    // The install this whole session chased: the heal ran, the retry took one
    // more edge refusal, and the command re-blocked with the token stamped —
    // dead forever under the very build that shipped the fix. A file that
    // MEASURES sendable earns one revive per launch.
    const { original } = wedgeOnePhoto({
      refusalResumedAt: '2026-08-17T12:00:00.000Z',
    });
    nativeState.sizes.set(original, 700_000);

    await expect(healOversizedEvidenceUploads()).resolves.toBe(1);

    const command = await photoCommand();
    expect(command?.status).toBe('queued');
    expect(command?.errorCode).toBeNull();
    // A size probe, never a decode: the re-encode already ran once for this
    // command and repeating it on every launch is what OOMs an older phone.
    expect(nativeState.attempted).toEqual([]);
  });

  it('leaves a still-OVERSIZED stamped file dead — no unbounded upload loop', async () => {
    const { original } = wedgeOnePhoto({
      refusalResumedAt: '2026-08-17T12:00:00.000Z',
    });
    nativeState.sizes.set(original, 9_400_000);

    await expect(healOversizedEvidenceUploads()).resolves.toBe(0);

    expect((await photoCommand())?.status).toBe('blocked');
  });

  it('revives at most once per LAUNCH, however many passes fire', async () => {
    // Same contract as the failed-uri set: passes fire on mount, foreground,
    // network flip and retry tick, so an unbounded revive would put one upload
    // per tick on a driver's data plan.
    const { original } = wedgeOnePhoto({
      refusalResumedAt: '2026-08-17T12:00:00.000Z',
    });
    nativeState.sizes.set(original, 700_000);

    await expect(healOversizedEvidenceUploads()).resolves.toBe(1);
    // The retry refuses again and the command re-blocks, exactly as before.
    const store = JSON.parse(nativeState.values[OFFLINE_STORE_KEY]) as {
      commands: Record<string, { status: string; errorCode: string | null }>;
    };
    const key = Object.keys(store.commands)[0];
    store.commands[key].status = 'blocked';
    store.commands[key].errorCode = 'http_413';
    nativeState.values[OFFLINE_STORE_KEY] = JSON.stringify(store);

    await expect(healOversizedEvidenceUploads()).resolves.toBe(0);
    expect((await photoCommand())?.status).toBe('blocked');
  });
});
