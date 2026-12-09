import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ConditionMarkRejectedError,
  attestNoDamage,
  attestationSurvivingConditions,
  clearRefusalBackoff,
  conditionSummaryForLoad,
  enqueueConditionMark,
  liveConditionMarks,
  listSessionCommands,
  loadSession,
  removeConditionMark,
  saveSession,
  type DurableInspectionSession,
} from './repository';
import { ensureCommand, mutateStore, normalizeSession, readStore } from './store';
import { conditionActionModel } from './condition-diagram-contract';
import { actorScopedKey, bindActorScope } from '@/lib/actor-scope';

// The durable stores are per-actor (src/lib/actor-scope.ts). A suite that
// touches one has to say which signed-in actor it runs as, and address the
// document by the SCOPED key the store actually writes.
const ACTOR_UNDER_TEST = { userId: 'user-under-test', orgId: 'org-under-test' };
bindActorScope(ACTOR_UNDER_TEST);
const OFFLINE_STORE_KEY = actorScopedKey('billingclerk.offline.store.v2', ACTOR_UNDER_TEST);

/**
 * The attestation's durable half, split out by SUBJECT.
 *
 * `condition-repository.test.ts` is at 555 of the 600 ceiling, and the
 * `vi.mock` preamble is file-scoped — duplicating it is the accepted cost of
 * the split, and the alternative (growing that file) trips the ratchet.
 */
const nativeState = vi.hoisted(() => ({ values: {} as Record<string, string> }));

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
    uri = 'document:///';
    exists = true;
    create() {}
    delete() {}
  }
  class File {
    uri = 'document:///file';
    exists = true;
    size = 1024;
    md5 = 'digest';
    async copy() {}
    delete() {}
  }
  return { Directory, File, Paths: { document: { uri: 'document:///' } } };
});

const KEY = 'load-1:vehicle-1:Pickup';

beforeEach(() => {
  nativeState.values = {};
});

async function freshSession(): Promise<DurableInspectionSession> {
  return loadSession('load-1', 'Pickup', 'vehicle-1');
}

/** Put a `sign-inspection` command on the outbox in a given state. */
async function seedSignCommand(
  session: DurableInspectionSession,
  status: 'retryable' | 'needs_attention' | 'blocked' | 'done',
  nextAttemptAt: string | null,
  attempts = 3
) {
  await mutateStore((store) => {
    const stored = store.sessions[session.key] ?? normalizeSession(session);
    store.sessions[session.key] = stored;
    const command = ensureCommand(store, stored, 'sign-inspection', null);
    command.status = status;
    command.nextAttemptAt = nextAttemptAt;
    command.attempts = attempts;
  });
}

async function signCommand(key: string) {
  return (await listSessionCommands(key)).find(
    (command) => command.kind === 'sign-inspection'
  );
}

describe('attestNoDamage — the affirmative clean claim', () => {
  it('stamps an instant on a session that has none', async () => {
    const session = await freshSession();
    expect(session.conditionNoDamageAt).toBeNull();
    const next = await attestNoDamage(session);
    expect(next.conditionNoDamageAt).not.toBeNull();
    // Durable, not just returned: the sign command is rebuilt from the STORED
    // session on every attempt, so a value that only lives in the reply is a
    // value the signature never carries.
    const store = await readStore();
    expect(store.sessions[KEY].conditionNoDamageAt).toBe(next.conditionNoDamageAt);
  });

  it('REFUSES while a live mark exists', async () => {
    // The server forces the column to null when the phase has any damage row,
    // so a session claiming both would show the driver a clean claim the
    // document will not print.
    const session = await enqueueConditionMark(await freshSession(), {
      code: 'S',
      view: 'left',
      x: 0.4,
      y: 0.5,
      area: 'left front door',
    });
    await expect(attestNoDamage(session)).rejects.toBeInstanceOf(
      ConditionMarkRejectedError
    );
    const store = await readStore();
    expect(store.sessions[KEY].conditionNoDamageAt).toBeNull();
  });

  it('refuses once the phase is signed', async () => {
    const session = await freshSession();
    await mutateStore((store) => {
      store.sessions[session.key] = normalizeSession({
        ...session,
        signedAt: '2026-08-16T12:00:00.000Z',
      });
    });
    await expect(attestNoDamage(session)).rejects.toBeInstanceOf(
      ConditionMarkRejectedError
    );
  });
});

describe('a stated visibility limitation forbids the clean claim (§18 item 10)', () => {
  it('REFUSES the attestation while any condition chip is ticked', async () => {
    // Before this, Dark / Rain / Snow / Dirty vehicle were drawn, stored, sent
    // and printed — and read by nothing. A vehicle the driver said they could
    // not see could be certified undamaged on the same signed document.
    for (const condition of ['Dark', 'Rain', 'Snow', 'DirtyVehicle'] as const) {
      nativeState.values = {};
      const session = await saveSession({
        ...(await freshSession()),
        conditions: [condition],
      });
      await expect(attestNoDamage(session)).rejects.toBeInstanceOf(
        ConditionMarkRejectedError
      );
      expect((await readStore()).sessions[KEY].conditionNoDamageAt).toBeNull();
    }
  });

  it('names the chip in the refusal, in the words the chip uses', async () => {
    const session = await saveSession({
      ...(await freshSession()),
      conditions: ['DirtyVehicle'],
    });
    await expect(attestNoDamage(session)).rejects.toThrow(/Dirty vehicle/);
  });

  it('refuses with the SAME sentence the disabled button carries', async () => {
    // Two routes to one driver: the button's `attestBlockedReason` when the
    // screen is current, and this thrown message when it is not. Two different
    // explanations for one blocked control teaches the driver that the app is
    // guessing, so both read the same builder.
    const session = await saveSession({
      ...(await freshSession()),
      conditions: ['Dark', 'Snow'],
    });
    const expected = conditionActionModel({
      allRequiredAnglesCovered: true,
      liveMarks: 0,
      noDamageAt: null,
      conditions: ['Dark', 'Snow'],
    }).attestBlockedReason;
    expect(expected).not.toBeNull();
    await expect(attestNoDamage(session)).rejects.toThrow(expected as string);
  });

  it('reads the STORED conditions, so a stale screen snapshot cannot launder it', async () => {
    // The refusal has to be a property of the durable session, not of whatever
    // the caller happens to be holding. A screen keeps its session in a ref and
    // the chips live on a DIFFERENT screen — so the snapshot reaching this call
    // is routinely older than the store.
    const clean = await freshSession();
    await saveSession({ ...clean, conditions: ['Snow'] });
    // `clean` still says []. The store says Snow.
    expect(clean.conditions).toEqual([]);
    await expect(attestNoDamage(clean)).rejects.toBeInstanceOf(
      ConditionMarkRejectedError
    );
  });

  it('takes the claim again once the chips are cleared', async () => {
    // The control has to COME BACK, exactly as it does when the last mark is
    // removed. A gate with no path back out is a trap (C-26).
    const session = await saveSession({
      ...(await freshSession()),
      conditions: ['Rain'],
    });
    await expect(attestNoDamage(session)).rejects.toBeInstanceOf(
      ConditionMarkRejectedError
    );
    const cleared = await saveSession({ ...session, conditions: [] });
    const attested = await attestNoDamage(cleared);
    expect(attested.conditionNoDamageAt).not.toBeNull();
  });
});

describe('ticking a chip RETRACTS a clean claim already made', () => {
  it('nulls conditionNoDamageAt when the conditions are saved', async () => {
    // THE ORDINARY YARD SEQUENCE, and the one the attest-time refusal cannot
    // reach: report no damage at 17:40, remember it was pouring, tick Rain at
    // 17:41. Nothing stood between that and a document asserting both.
    const attested = await attestNoDamage(await freshSession());
    expect(attested.conditionNoDamageAt).not.toBeNull();
    const rainy = await saveSession({ ...attested, conditions: ['Rain'] });
    expect(rainy.conditionNoDamageAt).toBeNull();
    // Durable, not just returned: the sign command is rebuilt from the STORED
    // session on every attempt.
    expect((await readStore()).sessions[KEY].conditionNoDamageAt).toBeNull();
  });

  it('does NOT restore the claim when the chip is unticked again', async () => {
    // The same asymmetry as `removeConditionMark`. Unticking Rain must not
    // re-assert a claim made before the driver remembered the weather — the
    // vehicle is back to "unstated" and the driver says what is true now.
    const attested = await attestNoDamage(await freshSession());
    const rainy = await saveSession({ ...attested, conditions: ['Rain'] });
    const dry = await saveSession({ ...rainy, conditions: [] });
    expect(dry.conditionNoDamageAt).toBeNull();
  });

  it('leaves an attestation alone when the save touches something else', async () => {
    // The retraction must fire on the contradiction, never on the write. A
    // save that clears the claim on every keystroke of the comments box would
    // be its own defect.
    const attested = await attestNoDamage(await freshSession());
    const commented = await saveSession({ ...attested, comments: 'Left at gate 4' });
    expect(commented.conditionNoDamageAt).toBe(attested.conditionNoDamageAt);
  });

  it('is a pure rule with a table, not a branch buried in the merge', async () => {
    expect(
      attestationSurvivingConditions({
        conditions: [],
        conditionNoDamageAt: '2026-08-16T09:00:00.000Z',
      })
    ).toBe('2026-08-16T09:00:00.000Z');
    expect(
      attestationSurvivingConditions({
        conditions: ['Dark'],
        conditionNoDamageAt: '2026-08-16T09:00:00.000Z',
      })
    ).toBeNull();
    // No claim in, no claim out — the rule never invents one.
    expect(
      attestationSurvivingConditions({ conditions: [], conditionNoDamageAt: null })
    ).toBeNull();
  });
});

describe('adding a mark CLEARS the clean claim', () => {
  it('nulls conditionNoDamageAt the moment an exception is recorded', async () => {
    const attested = await attestNoDamage(await freshSession());
    expect(attested.conditionNoDamageAt).not.toBeNull();
    const marked = await enqueueConditionMark(attested, {
      code: 'D',
      view: 'right',
      x: 0.6,
      y: 0.4,
      area: 'right rear panel',
    });
    // Without this a session asserts "clean" AND holds a mark, and the driver's
    // own screen would go on offering Finish over a retracted claim.
    expect(marked.conditionNoDamageAt).toBeNull();
    expect((await readStore()).sessions[KEY].conditionNoDamageAt).toBeNull();
  });

  it('does NOT restore the claim when the mark is removed again', async () => {
    // Deliberate. A driver who marks one mark then deletes it is back to
    // "unstated" and has to say what the truth now is — restoring the old
    // attestation would re-assert a claim made before they saw the damage.
    const attested = await attestNoDamage(await freshSession());
    const marked = await enqueueConditionMark(attested, {
      code: 'D',
      view: 'right',
      x: 0.6,
      y: 0.4,
      area: 'right rear panel',
    });
    const markId = liveConditionMarks(marked)[0].id;
    const cleared = await removeConditionMark(marked, markId);
    expect(liveConditionMarks(cleared)).toHaveLength(0);
    expect(cleared.conditionNoDamageAt).toBeNull();
  });
});

describe('rearmSignCommand — the driver never waits out a backoff they cannot see', () => {
  it('clears nextAttemptAt on a RETRYABLE sign command, leaving attempts alone', async () => {
    const session = await freshSession();
    await seedSignCommand(session, 'retryable', '2099-01-01T00:00:00.000Z', 3);
    await attestNoDamage(session);
    const command = await signCommand(KEY);
    expect(command?.nextAttemptAt).toBeNull();
    // attempts is what makes the retry replay under the SAME requestId, which
    // is what makes the server's idempotency guard recognise it. Resetting it
    // would re-send an already-committed signature under a new identity.
    expect(command?.attempts).toBe(3);
    expect(command?.status).toBe('retryable');
  });

  it('rearms on a MARK as well as on an attestation', async () => {
    const session = await freshSession();
    await seedSignCommand(session, 'retryable', '2099-01-01T00:00:00.000Z');
    await enqueueConditionMark(session, {
      code: 'S',
      view: 'left',
      x: 0.2,
      y: 0.2,
      area: 'left front door',
    });
    expect((await signCommand(KEY))?.nextAttemptAt).toBeNull();
  });

  it('never touches a needs_attention, blocked or done command', async () => {
    // `needs_attention` is a SERVER refusal whose backoff is what keeps a
    // refusal that has not cleared off the radio; `blocked` has its own
    // recovery path; `done` is settled and re-arming it would be fabricating a
    // pending signature.
    for (const status of ['needs_attention', 'blocked', 'done'] as const) {
      nativeState.values = {};
      const session = await freshSession();
      await seedSignCommand(session, status, '2099-01-01T00:00:00.000Z');
      await attestNoDamage(session);
      const command = await signCommand(KEY);
      expect(command?.status).toBe(status);
      expect(command?.nextAttemptAt).toBe('2099-01-01T00:00:00.000Z');
    }
  });

  it('leaves another session’s sign command alone', async () => {
    const mine = await freshSession();
    const other = await loadSession('load-2', 'Pickup', 'vehicle-9');
    await seedSignCommand(other, 'retryable', '2099-01-01T00:00:00.000Z');
    await attestNoDamage(mine);
    expect((await signCommand(other.key))?.nextAttemptAt).toBe(
      '2099-01-01T00:00:00.000Z'
    );
  });
});

describe('the Sync tap clears a retryable SIGN backoff', () => {
  it('nulls nextAttemptAt on a retryable sign-inspection for the pressed load', async () => {
    // The send-time condition check throws a plain Error, which classifies as
    // `retryable` with the ordinary backoff — capped at five minutes. Before
    // this, `clearRefusalBackoff` filtered to `needs_attention` only, so a
    // driver who fixed the condition, walked back to the phone and tapped Sync
    // watched nothing happen while the screen's own comment claimed the tap
    // cleared the backoff. `attestNoDamage` re-arms too, but it cannot catch a
    // refusal that lands AFTER the fix, and Sync is the only other lever.
    const session = await freshSession();
    await seedSignCommand(session, 'retryable', '2099-01-01T00:00:00.000Z', 4);
    expect(await clearRefusalBackoff('load-1')).toBe(1);
    const command = await signCommand(KEY);
    expect(command?.nextAttemptAt).toBeNull();
    // Untouched, so the retry replays under the SAME requestId the server
    // compares, and the attempt ceiling still ends a refusal that never clears.
    expect(command?.attempts).toBe(4);
    expect(command?.status).toBe('retryable');
  });

  it('leaves every OTHER retryable command on its backoff', async () => {
    // For a `save-fields` or an upload, `retryable` means a 429, a 5xx or a
    // dead radio, and the backoff is protecting a server or a battery. Sign is
    // the one whose refusal the DRIVER can clear.
    const session = await freshSession();
    await mutateStore((store) => {
      const stored = store.sessions[session.key] ?? normalizeSession(session);
      store.sessions[session.key] = stored;
      const command = ensureCommand(store, stored, 'save-fields', null);
      command.status = 'retryable';
      command.nextAttemptAt = '2099-01-01T00:00:00.000Z';
    });
    expect(await clearRefusalBackoff('load-1')).toBe(0);
    const save = (await listSessionCommands(KEY)).find(
      (command) => command.kind === 'save-fields'
    );
    expect(save?.nextAttemptAt).toBe('2099-01-01T00:00:00.000Z');
  });

  it('stays scoped to the load whose button was pressed', async () => {
    const other = await loadSession('load-2', 'Pickup', 'vehicle-9');
    await seedSignCommand(other, 'retryable', '2099-01-01T00:00:00.000Z');
    expect(await clearRefusalBackoff('load-1')).toBe(0);
    expect((await signCommand(other.key))?.nextAttemptAt).toBe(
      '2099-01-01T00:00:00.000Z'
    );
  });
});

describe('normalizeSession — the brick-every-device guard', () => {
  it('reads a PRE-UPGRADE document back as null, never undefined', async () => {
    // `normalizeSession` starts with `...session`, so a field with no explicit
    // `?? null` line reads back `undefined` on every document written before
    // this build. `readStoreUnsafe` casts through `unknown`, so tsc never sees
    // it, and the first truthiness test on it silently claims the vehicle was
    // never attested — or, on a field with a method call, throws inside
    // `readStoreUnsafe` as the unrecoverable "Saved offline data is unreadable"
    // dead end. THE STORE VERSION STAYS 2; this function IS the migration.
    nativeState.values[OFFLINE_STORE_KEY] = JSON.stringify({
      version: 2,
      migrations: ['stop-assertion-backfill-v1'],
      commands: {},
      sessions: {
        [KEY]: {
          key: KEY,
          loadId: 'load-1',
          vehicleId: 'vehicle-1',
          phase: 'Pickup',
          token: null,
          inspectionId: null,
          signerName: null,
          odometer: null,
          conditions: [],
          comments: null,
          signatures: {},
          signatureLocation: null,
          evidence: [],
          damages: [],
          damageCount: 0,
          finishQueuedAt: null,
          signedAt: null,
          workflowConfirmedAt: null,
          completedAt: null,
          stopAssertedAt: null,
          feedback: {
            answer: null,
            notes: null,
            dismissedAt: null,
            submittedAt: null,
          },
          updatedAt: '2026-08-01T00:00:00.000Z',
        },
      },
    });
    const session = await loadSession('load-1', 'Pickup', 'vehicle-1');
    expect(session.conditionNoDamageAt).toBeNull();
    expect('conditionNoDamageAt' in session).toBe(true);
    expect(session.conditionNoDamageAt).not.toBeUndefined();
  });

  it('back-fills NOTHING — an old session is never retroactively attested', async () => {
    // Inventing an attestation would fabricate the exact legal record this work
    // exists to prevent, and `finishQueuedAt` is exactly the population that
    // would be tempting to default from.
    nativeState.values[OFFLINE_STORE_KEY] = JSON.stringify({
      version: 2,
      migrations: ['stop-assertion-backfill-v1'],
      commands: {},
      sessions: {
        [KEY]: {
          key: KEY,
          loadId: 'load-1',
          vehicleId: 'vehicle-1',
          phase: 'Pickup',
          token: null,
          inspectionId: null,
          signerName: 'Jane',
          odometer: null,
          conditions: [],
          comments: null,
          signatures: {},
          signatureLocation: null,
          evidence: [],
          damages: [],
          damageCount: 0,
          finishQueuedAt: '2026-08-01T00:00:00.000Z',
          signedAt: '2026-08-01T00:05:00.000Z',
          workflowConfirmedAt: null,
          completedAt: null,
          stopAssertedAt: null,
          feedback: {
            answer: null,
            notes: null,
            dismissedAt: null,
            submittedAt: null,
          },
          updatedAt: '2026-08-01T00:00:00.000Z',
        },
      },
    });
    const session = await loadSession('load-1', 'Pickup', 'vehicle-1');
    expect(session.conditionNoDamageAt).toBeNull();
  });

  it('newSession() carries the field', async () => {
    const session = await freshSession();
    expect(session.conditionNoDamageAt).toBeNull();
  });
});

describe('conditionSummaryForLoad — attested vehicles are COUNTED, never inferred', () => {
  it('counts only sessions that actually made the claim', async () => {
    const one = await loadSession('load-1', 'Pickup', 'vehicle-1');
    await attestNoDamage(one);
    // vehicle-2 exists, has been touched, and nobody said anything about it.
    await loadSession('load-1', 'Pickup', 'vehicle-2');
    const summary = await conditionSummaryForLoad('load-1', 'Pickup', [
      'vehicle-1',
      'vehicle-2',
    ]);
    expect(summary.attestedVehicles).toBe(1);
    expect(summary.marks).toBe(0);
  });

  it('does not count an attested-then-marked session', async () => {
    const one = await loadSession('load-1', 'Pickup', 'vehicle-1');
    const attested = await attestNoDamage(one);
    await enqueueConditionMark(attested, {
      code: 'S',
      view: 'left',
      x: 0.3,
      y: 0.3,
      area: 'left front door',
    });
    const summary = await conditionSummaryForLoad('load-1', 'Pickup', ['vehicle-1']);
    expect(summary.attestedVehicles).toBe(0);
    expect(summary.marks).toBe(1);
  });

  it('does not count a LEGACY session that holds both a claim and a chip', async () => {
    // Reachable on real devices, not a fixture curiosity: a session attested
    // and then chip-ticked under the previous build persisted both, and
    // `normalizeSession` back-fills nothing on upgrade. The server refuses to
    // record that row at signing, so counting it here would have the phone
    // telling the driver "1 vehicle reported clean" about a vehicle whose bill
    // of lading says no condition report was recorded.
    const one = await loadSession('load-1', 'Pickup', 'vehicle-1');
    await mutateStore((store) => {
      store.sessions[one.key] = normalizeSession({
        ...one,
        conditions: ['Snow'],
        conditionNoDamageAt: '2026-08-16T09:00:00.000Z',
      });
    });
    const summary = await conditionSummaryForLoad('load-1', 'Pickup', ['vehicle-1']);
    expect(summary.attestedVehicles).toBe(0);
    expect(summary.marks).toBe(0);
  });

  it('ignores a session whose vehicle left the manifest', async () => {
    const gone = await loadSession('load-1', 'Pickup', 'vehicle-gone');
    await attestNoDamage(gone);
    const summary = await conditionSummaryForLoad('load-1', 'Pickup', ['vehicle-1']);
    expect(summary.attestedVehicles).toBe(0);
  });
});
