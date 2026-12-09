import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api-error';
import { bindActorScope } from '@/lib/actor-scope';
import { expoFetchError } from '@/offline/transport-failures';

// The durable stores are per-actor (src/lib/actor-scope.ts). A suite that
// touches one has to say which signed-in actor it runs as, and address the
// document by the SCOPED key the store actually writes.
const ACTOR_UNDER_TEST = { userId: 'user-under-test', orgId: 'org-under-test' };
bindActorScope(ACTOR_UNDER_TEST);

const nativeState = vi.hoisted(() => ({
  values: {} as Record<string, string>,
  online: true,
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

vi.mock('expo-file-system', () => {
  class Directory {
    uri: string;
    exists = true;
    constructor(...parts: (string | { uri: string })[]) {
      const [base, ...children] = parts.map((part) =>
        typeof part === 'string' ? part : part.uri
      );
      this.uri = children.length
        ? `${base?.replace(/\/$/, '')}/${children.join('/')}`
        : (base ?? '');
    }
    create() {}
    delete() {
      this.exists = false;
    }
  }
  class File {
    uri: string;
    exists = true;
    constructor(...parts: (string | { uri: string })[]) {
      const [base, ...children] = parts.map((part) =>
        typeof part === 'string' ? part : part.uri
      );
      this.uri = children.length
        ? `${base?.replace(/\/$/, '')}/${children.join('/')}`
        : (base ?? '');
    }
    async copy() {}
    delete() {
      this.exists = false;
    }
  }
  return { Directory, File, Paths: { document: { uri: 'file:///documents/' } } };
});

vi.mock('expo-network', () => ({
  getNetworkStateAsync: vi.fn(async () => ({
    isConnected: nativeState.online,
    isInternetReachable: nativeState.online,
  })),
}));

const submitPti = vi.fn();
const uploadPtiPhoto = vi.fn();
vi.mock('./pti-transport', () => ({
  submitPti: (...args: unknown[]) => submitPti(...args),
  uploadPtiPhoto: (...args: unknown[]) => uploadPtiPhoto(...args),
}));

const {
  discardDraftIfFullySynced,
  enqueuePtiPhoto,
  listDraftCommands,
  loadDraftForSync,
  queuePtiSubmission,
  stagePtiSignature,
  startDraft,
  activeDraft,
} = await import('./pti-repository');
const { syncPtiDraft } = await import('./pti-sync');

const template = {
  id: 'template-1',
  equipmentType: 'car-hauler',
  name: 'Standard pre-trip',
  version: 1,
  sections: [
    {
      key: 'exterior',
      label: 'Exterior',
      items: [{ key: 'tires', label: 'Tires', critical: false }],
    },
  ],
};
const lookup = (id: string) => (id === template.id ? template : null);

/** A draft whose only checklist item is answered — required before
 *  `queuePtiSubmission` will actually reach the transport layer, since
 *  `toSubmissionItems` throws on any unanswered item first. */
async function answeredDraft(templateId = template.id) {
  const { saveDraftAnswer } = await import('./pti-repository');
  const draft = await startDraft('PreTrip', templateId, 'mut-1');
  return saveDraftAnswer(draft, 'exterior', 'tires', {
    result: 'Pass',
    note: null,
    severity: null,
  });
}

beforeEach(() => {
  nativeState.values = {};
  nativeState.online = true;
  submitPti.mockReset();
  uploadPtiPhoto.mockReset();
});

describe('offline', () => {
  it('does not touch the network at all', async () => {
    nativeState.online = false;
    const draft = await startDraft('PreTrip', template.id, 'mut-1');
    await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);

    const summary = await syncPtiDraft('PreTrip', lookup);

    expect(summary.offline).toBe(true);
    expect(submitPti).not.toHaveBeenCalled();
  });
});

describe('a successful full pass', () => {
  it('submits, drains photos, and retains acknowledgement until the driver dismisses it', async () => {
    let draft = await answeredDraft();
    draft = await enqueuePtiPhoto(draft, 'exterior', 'tires', 'file:///tmp/a.jpg');
    draft = await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), { lat: 1, lng: 2 });

    submitPti.mockResolvedValue({ ok: true, replayed: false, inspection: { id: 'insp-1' } });
    uploadPtiPhoto.mockResolvedValue({ photo: { id: 'photo-remote-1', sectionKey: 'exterior', itemKey: 'tires' } });

    const summary = await syncPtiDraft(draft.key, lookup);

    expect(submitPti).toHaveBeenCalledTimes(1);
    expect(uploadPtiPhoto).toHaveBeenCalledTimes(1);
    // The photo upload must carry the inspectionId returned by submit.
    expect(uploadPtiPhoto.mock.calls[0][0]).toBe('insp-1');
    expect(summary.blocked).toBe(0);
    // RETIRED, not deleted, and not still live either (C-72).
    //
    // The draft is retained so the success screen can render a truthful
    // server-confirmed state from it — but it is retired the moment the submit
    // is acknowledged, so the checklist screen's redirect cannot fire and
    // Today can offer the next inspection. `activeDraft` is the UI's reader
    // and must therefore report nothing; `loadDraftForSync` still holds the
    // acknowledgement.
    expect(await activeDraft('PreTrip')).toBeNull();
    const retained = await loadDraftForSync('PreTrip');
    expect(retained?.inspectionId).toBe('insp-1');
    expect(retained?.retiredAt).not.toBeNull();
    // AND THE LOOP DOES NOT COLLECT IT (review F5, answered by keeping the
    // collection out of here and adding a launch sweep instead): the row is
    // still there, still collectable, and `reconcilePtiAgainstToday` sweeps it
    // on the next launch if the driver never taps Done.
    expect(await discardDraftIfFullySynced('PreTrip')).toBe(true);
    expect(await loadDraftForSync('PreTrip')).toBeNull();
  });

  it('never uploads a photo before the submission call has been made', async () => {
    let draft = await answeredDraft();
    draft = await enqueuePtiPhoto(draft, 'exterior', 'tires', 'file:///tmp/a.jpg');
    draft = await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);

    let submitCalledBeforePhoto = false;
    submitPti.mockImplementation(async () => {
      submitCalledBeforePhoto = uploadPtiPhoto.mock.calls.length === 0;
      return { ok: true, replayed: false, inspection: { id: 'insp-1' } };
    });
    uploadPtiPhoto.mockResolvedValue({ photo: { id: 'p1', sectionKey: null, itemKey: null } });

    const summary = await syncPtiDraft(draft.key, lookup);
    expect(submitPti).toHaveBeenCalledTimes(1);
    expect(uploadPtiPhoto).toHaveBeenCalledTimes(1);
    expect(summary.blocked).toBe(0);
    expect(submitCalledBeforePhoto).toBe(true);
  });
});

describe('failure handling', () => {
  it('leaves the submission queued for retry on a 500', async () => {
    const draft = await answeredDraft();
    await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);
    submitPti.mockRejectedValue(new ApiRequestError(500, 'server error'));

    const summary = await syncPtiDraft('PreTrip', lookup);

    expect(summary.blocked).toBe(0);
    expect(summary.pending).toBe(1);
    const [command] = await listDraftCommands('PreTrip');
    expect(command.status).toBe('retryable');
    expect(command.nextAttemptAt).not.toBeNull();
  });

  it('blocks the submission on a permanent 422 and never retries it automatically', async () => {
    const draft = await answeredDraft();
    await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);
    submitPti.mockRejectedValue(new ApiRequestError(422, 'bad request'));

    const summary = await syncPtiDraft('PreTrip', lookup);

    expect(summary.blocked).toBe(1);
    const [command] = await listDraftCommands('PreTrip');
    expect(command.status).toBe('blocked');

    submitPti.mockClear();
    await syncPtiDraft('PreTrip', lookup);
    expect(submitPti).not.toHaveBeenCalled();
  });

  it('never hands the PTI outbox a status its durable store cannot hold', async () => {
    // PTI shares classifySyncFailure but keeps a two-status enum. If a
    // `needs_attention` ever leaked through, use-pti-draft's submissionState
    // falls through to 'acknowledged' — telling a driver the server accepted a
    // pre-trip inspection it refused.
    const draft = await answeredDraft();
    await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);
    submitPti.mockRejectedValue(
      new ApiRequestError(422, 'refused', {
        error: 'refused',
        reason: 'insufficient_evidence',
      })
    );

    const summary = await syncPtiDraft('PreTrip', lookup);

    expect(summary.blocked).toBe(1);
    const [command] = await listDraftCommands('PreTrip');
    expect(command.status).toBe('blocked');
  });

  it('leaves the submit command queued if the template is not cached yet', async () => {
    const draft = await startDraft('PreTrip', 'unknown-template', 'mut-1');
    await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);

    const summary = await syncPtiDraft('PreTrip', () => null);

    expect(submitPti).not.toHaveBeenCalled();
    expect(summary.pending).toBe(1);
  });

  /**
   * THE DEFECT THIS SUITE EXISTS FOR (C-74, D-2026-0908-34).
   *
   * `submitPti` threw `Unsupported FormDataPart implementation` on the owner's
   * phone — the runtime refusing the multipart part shape while BUILDING the
   * request, so no POST was ever made. It carried no HTTP status and was not a
   * transport failure, so the outbox retried it as `network_unreachable`,
   * eight attempts deep, telling a driver on full signal to wait for their
   * connection to return.
   *
   * Time is advanced between passes because a `retryable` row writes a future
   * `nextAttemptAt` and would otherwise be filtered out as not due — the same
   * reason the real device took hours to reach eight attempts.
   */
  it('retires a client fault after three attempts instead of retrying it as offline', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-09-08T12:00:00.000Z'));
      const draft = await answeredDraft();
      await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);
      submitPti.mockRejectedValue(
        new Error('Unsupported FormDataPart implementation')
      );

      for (const minute of [0, 10]) {
        vi.setSystemTime(new Date(`2026-09-08T12:${String(minute).padStart(2, '0')}:00.000Z`));
        await syncPtiDraft('PreTrip', lookup);
        const [pending] = await listDraftCommands('PreTrip');
        expect(pending.status).toBe('retryable');
        expect(pending.errorCode).toBe('network_unreachable');
      }

      vi.setSystemTime(new Date('2026-09-08T12:20:00.000Z'));
      const summary = await syncPtiDraft('PreTrip', lookup);

      expect(submitPti).toHaveBeenCalledTimes(3);
      expect(summary.blocked).toBe(1);
      const [command] = await listDraftCommands('PreTrip');
      expect(command.status).toBe('blocked');
      expect(command.errorCode).toBe('client_error');
      // The error TEXT survives: it is what the success screen shows the
      // driver and what dispatch needs to hear.
      expect(command.error).toBe('Unsupported FormDataPart implementation');
      expect(command.nextAttemptAt).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never retires a genuine transport failure, however many attempts it takes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const draft = await answeredDraft();
      await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);
      submitPti.mockRejectedValue(expoFetchError());

      for (const minute of [0, 10, 20, 30, 40]) {
        vi.setSystemTime(new Date(`2026-09-08T12:${String(minute).padStart(2, '0')}:00.000Z`));
        await syncPtiDraft('PreTrip', lookup);
        const [command] = await listDraftCommands('PreTrip');
        expect(command.status).toBe('retryable');
        expect(command.errorCode).toBe('network_unreachable');
      }
      expect(submitPti).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never retires a wait on local state — an uncached checklist keeps retrying', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const draft = await startDraft('PreTrip', 'unknown-template', 'mut-1');
      await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);

      for (const minute of [0, 10, 20, 30]) {
        vi.setSystemTime(new Date(`2026-09-08T12:${String(minute).padStart(2, '0')}:00.000Z`));
        await syncPtiDraft('PreTrip', () => null);
        const [command] = await listDraftCommands('PreTrip');
        expect(command.status).toBe('retryable');
      }
      expect(submitPti).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('concurrent calls for the same draft', () => {
  it('coalesces into a single in-flight run', async () => {
    const draft = await answeredDraft();
    await queuePtiSubmission(await stagePtiSignature(draft, 'file:///tmp/submit-signature.png'), null);
    const pending: { resolve: (() => void) | null } = { resolve: null };
    submitPti.mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.resolve = () =>
            resolve({ ok: true, replayed: false, inspection: { id: 'insp-1' } });
        })
    );

    const first = syncPtiDraft('PreTrip', lookup);
    const second = syncPtiDraft('PreTrip', lookup);
    // `submitPti` is only reached after several real microtask hops through
    // the durable-store promise chain (readStore -> claim -> execute), so
    // wait for it to actually be invoked before releasing it — calling
    // `pending.resolve` synchronously here would race a still-null closure.
    await vi.waitFor(() => {
      if (!pending.resolve) throw new Error('submitPti not called yet');
    });
    pending.resolve?.();
    await Promise.all([first, second]);

    expect(submitPti).toHaveBeenCalledTimes(1);
  });
});
