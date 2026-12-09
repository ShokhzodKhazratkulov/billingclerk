import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindActorScope } from '@/lib/actor-scope';

/**
 * THE REAL WIRE, not a mocked `apiRequest` or a hand-built `ApiRequestError`.
 *
 * `pti-sync.test.ts` proves the OUTBOX does the right thing once handed an
 * `ApiRequestError` — it mocks `./pti-transport` and constructs the error
 * directly. That leaves one hop unexercised: whether the REAL `submitPti`
 * (`pti-transport.ts` → `@/lib/api`'s real `apiRequest` → a real `fetch`)
 * actually turns a genuine HTTP 500 into that same `ApiRequestError` shape.
 *
 * The measured incident (2026-09-09, prod deployment 6c1c320e): five
 * `POST /api/mobile/v1/pti` submissions each got back exactly what
 * `src/app/api/mobile/v1/pti/route.ts`'s catch block sends —
 * `NextResponse.json({ error: "Failed to submit PTI", reason: "submit_failed" },
 * { status: 500 })` — after the signature had already reached R2. This suite
 * replays that literal response through the whole client stack and asserts
 * the driver-facing outcome it produces, so a change to any hop (`lib/api.ts`
 * parsing the body, `classifySyncFailure`'s status branch, `ptiFailureCode`'s
 * name-over-status rule) that quietly turned this into `client_error` —
 * "This phone could not send it" — would go red here.
 */

const ACTOR_UNDER_TEST = { userId: 'user-real-500', orgId: 'org-real-500' };
bindActorScope(ACTOR_UNDER_TEST);

const nativeState = vi.hoisted(() => ({
  values: {} as Record<string, string>,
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
    get size() { return 3; }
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
    // The one method `multipartFile` (`@/lib/multipart-file.ts`) actually
    // calls — real here, unlike `pti-sync.test.ts`'s mock, because this suite
    // exercises the real transport rather than stubbing it out.
    async bytes() {
      return new Uint8Array([1, 2, 3]);
    }
  }
  return { Directory, File, Paths: { document: { uri: 'file:///documents/' } } };
});

vi.mock('expo-network', () => ({
  getNetworkStateAsync: vi.fn(async () => ({
    isConnected: true,
    isInternetReachable: true,
  })),
}));

vi.mock('@/lib/auth-client', () => ({
  apiOrigin: 'https://example.test',
  authClient: { getCookie: () => 'session=fake' },
}));

const { saveDraftAnswer, listDraftCommands, queuePtiSubmission, stagePtiSignature, startDraft } =
  await import('./pti-repository');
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

/** The route's real 500 body verbatim — `ptiRefusal(500, "submit_failed",
 *  "Failed to submit PTI")` in `src/app/api/mobile/v1/pti/route.ts`'s catch. */
const SERVER_500_BODY = { error: 'Failed to submit PTI', reason: 'submit_failed' };

async function signedSubmittableDraft() {
  let draft = await startDraft('PreTrip', template.id, 'mut-real-500', {
    truckId: 'truck-1',
    trailerId: null,
    tripId: null,
    equipmentLabel: 'Truck 101',
    shiftDate: '2026-09-09',
    timeZone: 'America/New_York',
  });
  draft = await saveDraftAnswer(draft, 'exterior', 'tires', {
    result: 'Pass',
    note: null,
    severity: null,
  });
  draft = await stagePtiSignature(draft, 'file:///tmp/signature.png');
  return queuePtiSubmission(draft, null);
}

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => body,
  };
}

beforeEach(() => {
  nativeState.values = {};
});

describe('a real 500 from the PTI route, as the server actually sends it', () => {
  it('classifies as a retryable server refusal, never client_error', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(500, SERVER_500_BODY));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await signedSubmittableDraft();

      const summary = await syncPtiDraft('PreTrip', lookup);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(summary.blocked).toBe(0);
      expect(summary.pending).toBe(1);
      const [command] = await listDraftCommands('PreTrip');
      // NOT 'blocked' — a real ApiRequestError(500) is retryable regardless
      // of attempt count (`classifySyncFailure`'s `error.status >= 500`
      // branch returns before the client-error ceiling is ever consulted).
      expect(command.status).toBe('retryable');
      // The SERVER's own name survives (`ptiFailureCode`), not a generic
      // `http_500` — this is what lets the success screen say "The server
      // could not accept this inspection yet: Failed to submit PTI" instead
      // of a status code.
      expect(command.errorCode).toBe('submit_failed');
      expect(command.error).toBe('Failed to submit PTI');
      expect(command.nextAttemptAt).not.toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('drains and reaches acknowledged once the server is fixed, no manual intervention beyond the next drain', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-09-09T20:53:00.000Z'));
      let fetchMock = vi.fn(async () => jsonResponse(500, SERVER_500_BODY));
      vi.stubGlobal('fetch', fetchMock);
      await signedSubmittableDraft();
      await syncPtiDraft('PreTrip', lookup);
      let [command] = await listDraftCommands('PreTrip');
      expect(command.status).toBe('retryable');

      // The server is fixed (the Prisma nested-create bug is patched) and the
      // backoff window the first failure wrote has elapsed.
      vi.setSystemTime(new Date(new Date(command.nextAttemptAt as string).getTime() + 1));
      fetchMock = vi.fn(async () =>
        jsonResponse(200, { ok: true, replayed: false, inspection: { id: 'insp-real-1' } })
      );
      vi.stubGlobal('fetch', fetchMock);

      const summary = await syncPtiDraft('PreTrip', lookup);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(summary.blocked).toBe(0);
      [command] = await listDraftCommands('PreTrip');
      expect(command.status).toBe('done');
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  /**
   * Item 3 of the task: the signature is staged once (`stagePtiSignature`
   * copies it into the draft's durable evidence directory), but `submitPti`
   * reads `draft.signatureUri` and rebuilds the multipart part on EVERY call.
   * A failed send does not consume or clear the staged file — `deferPtiCommand`
   * touches only the command row, never the draft — so the SAME signature
   * bytes go out again on the next attempt. This is why the five real 500 hits
   * left five orphan R2 objects: the server's `putDocument` runs, and succeeds,
   * before the Prisma create that then fails, on every single attempt.
   */
  it('re-sends the staged signature on every retry — the file is never consumed by a failed attempt', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-09-09T20:53:00.000Z'));
      const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
        jsonResponse(500, SERVER_500_BODY)
      );
      vi.stubGlobal('fetch', fetchMock);
      const staged = await signedSubmittableDraft();
      const stagedSignatureUri = staged.signatureUri;
      expect(stagedSignatureUri).not.toBeNull();

      await syncPtiDraft('PreTrip', lookup);
      let [command] = await listDraftCommands('PreTrip');

      vi.setSystemTime(new Date(new Date(command.nextAttemptAt as string).getTime() + 1));
      await syncPtiDraft('PreTrip', lookup);
      [command] = await listDraftCommands('PreTrip');

      expect(fetchMock).toHaveBeenCalledTimes(2);
      for (const call of fetchMock.mock.calls) {
        const form = call[1]?.body as FormData;
        // The part is present on BOTH attempts — nothing about a refusal
        // removes it from the request, so the same bytes travel twice.
        expect(form.get('signature')).not.toBeNull();
      }
      // And the draft's own pointer to the staged file is untouched — a
      // failed submit is not treated as having consumed the signature.
      const [reloaded] = await listDraftCommands('PreTrip');
      expect(reloaded.status).toBe('retryable');
      const stillStaged = await import('./pti-repository').then((m) =>
        m.loadDraftForSync('PreTrip')
      );
      expect(stillStaged?.signatureUri).toBe(stagedSignatureUri);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
