import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api-error';
import { classifySyncFailure } from './sync-contract';
import { mintInspectionToken, signInspection } from './transport';
import type { DurableInspectionSession, QueuedDamage } from './store-types';

/**
 * THE ANTI-STRANDING GUARD.
 *
 * A 422 is terminal for the life of the install: `classifySyncFailure` maps
 * every non-401/403/429/5xx to `blocked`, `claimCommand` refuses a `blocked`
 * command, and only the authentication path revives one. So the condition
 * refusal — the one refusal a driver can actually satisfy — must never arrive
 * as an `ApiRequestError`, and that property is asserted through
 * `classifySyncFailure` itself rather than by reading the throw site.
 *
 * A driver stranded here loses a SIGNATURE, on a signed legal document, with
 * both parties already gone. That is why this is the most important assertion
 * in the change.
 */
vi.mock('@/lib/auth-client', () => ({
  apiOrigin: 'https://example.test',
  authClient: { getCookie: () => '' },
}));

// `transport.ts` reaches `liveConditionMarks`, which lives beside the durable
// store. Nothing here touches the store, but the module graph loads it.
vi.mock('expo-sqlite/kv-store', () => ({
  default: { getItem: vi.fn(async () => null), setItem: vi.fn(async () => undefined), removeItem: vi.fn(async () => undefined) },
}));
vi.mock('expo-file-system', () => ({
  Paths: { document: { uri: 'file:///documents/' } },
  Directory: class {},
  File: class {},
}));
vi.mock('@/lib/runtime-modes', () => ({
  mobileRuntimeModes: { cameraPreview: false, demoMode: false, phase5Qa: false },
}));

function mark(overrides: Partial<QueuedDamage> = {}): QueuedDamage {
  return {
    id: 'mark-1',
    code: 'S',
    area: 'left front door',
    note: null,
    view: 'left',
    x: 0.4,
    y: 0.5,
    anchorEvidenceId: null,
    removedAt: null,
    status: 'queued',
    attempts: 0,
    remoteId: null,
    error: null,
    ...overrides,
  };
}

function session(
  overrides: Partial<DurableInspectionSession> = {}
): DurableInspectionSession {
  return {
    key: 'load-1:vehicle-1:Pickup',
    loadId: 'load-1',
    vehicleId: 'vehicle-1',
    phase: 'Pickup',
    token: 'token-1',
    inspectionId: 'inspection-1',
    signerName: 'Jane Shipper',
    odometer: 1,
    conditions: [],
    comments: null,
    signatures: { consignor: 'file:///c.png', driver: 'file:///d.png' },
    signatureLocation: null,
    evidence: [],
    damages: [],
    damageCount: 0,
    finishQueuedAt: null,
    signedAt: null,
    workflowConfirmedAt: null,
    completedAt: null,
    stopAssertedAt: null,
    conditionNoDamageAt: null,
    feedback: { answer: null, notes: null, dismissedAt: null, submittedAt: null },
    updatedAt: new Date().toISOString(),
    ...overrides,
    tripScope: overrides.tripScope ?? null,
  };
}

function respondWith(status: number, body: unknown) {
  // Parameters are DECLARED, because the assertions read the request back out
  // of `mock.calls`. A zero-arg `vi.fn` types those calls as `[]` and every
  // read of the sent FormData becomes a tsc error rather than an assertion.
  const fetchMock = vi.fn(
    async (_url: string, _init: { body: FormData }) =>
      new Response(JSON.stringify(body), { status })
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('mintInspectionToken — exact Trip reauthorization scope', () => {
  it('sends all three Trip identifiers with the load, phase, and vehicle', async () => {
    const api = await import('@/lib/api');
    const request = vi.spyOn(api, 'apiRequest').mockResolvedValue({
      inspectionId: 'inspection-1',
      token: 'token-1',
      phase: 'Delivery',
    });
    await mintInspectionToken(
      session({
        phase: 'Delivery',
        tripScope: {
          tripId: 'trip-1',
          stopId: 'stop-2',
          movementId: 'movement-1',
        },
      })
    );
    const options = request.mock.calls[0]?.[2] as RequestInit;
    expect(JSON.parse(options.body as string)).toEqual({
      loadId: 'load-1',
      phase: 'Delivery',
      vehicleId: 'vehicle-1',
      tripScope: {
        tripId: 'trip-1',
        stopId: 'stop-2',
        movementId: 'movement-1',
      },
    });
  });
});

describe('signInspection — the send-time condition check', () => {
  it('throws a RETRYABLE plain Error with no marks and no attestation', async () => {
    // The mint-time gate is not enough: `assertUnsigned` deliberately permits
    // mark edits after Finish, and `delete-damage` drains at priority 3 ahead
    // of `sign-inspection` at 5. The last live mark can be gone by now.
    const fetchMock = respondWith(200, { ok: true });
    const error = await signInspection(session(), 'req-1').catch(
      (cause: unknown) => cause
    );
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ApiRequestError);
    expect((error as Error).message).toBe(
      "Record the vehicle's condition before signing."
    );
    expect(classifySyncFailure(error, 1).status).toBe('retryable');
    // Refused before the request was even built — no signature bytes uploaded.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends when a live mark exists', async () => {
    const fetchMock = respondWith(200, { ok: true });
    await expect(
      signInspection(session({ damages: [mark()] }), 'req-2')
    ).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does NOT count a removed mark as a stated condition', () => {
    // A tombstone is hidden from every count and list; treating it as evidence
    // would let a driver satisfy the check by adding a mark and deleting it.
    return expect(
      signInspection(
        session({ damages: [mark({ removedAt: new Date().toISOString() })] }),
        'req-3'
      )
    ).rejects.toThrow("Record the vehicle's condition before signing.");
  });

  it('sends when a visibility chip was recorded, and claims nothing clean', async () => {
    // Owner ruling, §18 item 10. A ticked chip is a STATEMENT — "I could not
    // see all of it" — so it satisfies this gate exactly as a mark does. Before
    // the ruling this refused, which stranded the honest driver: the clean
    // claim is unavailable while a chip stands, so the only routes to a
    // signature were retracting the chip or inventing a mark.
    const fetchMock = respondWith(200, { ok: true });
    await expect(
      signInspection(session({ conditions: ['Dark'] }), 'req-chip')
    ).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // And the request carries NO attestation: the chip opened the signature, it
    // did not become a clean claim. `attestNoDamage` refuses such a session and
    // `saveSession` retracts any earlier claim, so the field is absent — the
    // server nulls the column regardless, which is the belt behind this.
    const form = fetchMock.mock.calls[0][1].body as FormData;
    expect(form.get('conditionNoDamageAt')).toBeNull();
    expect(form.get('conditionCapture')).toBe('v2');
  });

  it('does NOT count a blank condition entry as a stated condition', () => {
    // The empty array wearing a costume. Treating whitespace as a statement
    // would reopen the silent-vehicle hole through the back door.
    //
    // The CAST is the point, not a shortcut: `InspectionCondition` forbids this
    // value, so nothing in the app can type it — but `readStoreUnsafe` parses
    // the durable document through `unknown`, so a corrupted or hand-edited
    // store hands exactly this to the check with tsc none the wiser. That is
    // the only route this defect could take, so it is the route the test takes.
    const corrupted = ['  '] as unknown as DurableInspectionSession['conditions'];
    return expect(
      signInspection(session({ conditions: corrupted }), 'req-blank')
    ).rejects.toThrow("Record the vehicle's condition before signing.");
  });

  it('sends when the driver reported no damage', async () => {
    const fetchMock = respondWith(200, { ok: true });
    await expect(
      signInspection(
        session({ conditionNoDamageAt: '2026-08-16T09:00:00.000Z' }),
        'req-4'
      )
    ).resolves.toBeUndefined();
    const form = fetchMock.mock.calls[0][1].body;
    expect(form.get('conditionNoDamageAt')).toBe('2026-08-16T09:00:00.000Z');
  });
});

describe('signInspection — the capability declaration', () => {
  it('always declares conditionCapture=v2', async () => {
    // A CLIENT CAPABILITY, not a permission. A client that sends it can satisfy
    // a server condition gate; one that does not is exempt and behaves exactly
    // as it does today. Without it in the field first, turning the gate on
    // would refuse every older binary with no control to satisfy it (C-26).
    const fetchMock = respondWith(200, { ok: true });
    await signInspection(session({ damages: [mark()] }), 'req-5');
    const form = fetchMock.mock.calls[0][1].body;
    expect(form.get('conditionCapture')).toBe('v2');
  });

  it('omits conditionNoDamageAt entirely when nothing was attested', async () => {
    // Never an empty string: the route treats a blank as absent, and sending
    // one would put a field on the wire that asserts nothing.
    const fetchMock = respondWith(200, { ok: true });
    await signInspection(session({ damages: [mark()] }), 'req-6');
    const form = fetchMock.mock.calls[0][1].body;
    expect(form.get('conditionNoDamageAt')).toBeNull();
  });
});

describe('signInspection — the marks the signature declares it removed', () => {
  it('carries the SERVER ids of the tombstoned marks', async () => {
    // The F6 repair on the wire. Without this field the server signs with the
    // mark still in the database, the queued `delete-damage` then meets the
    // post-sign seal, and a mark the driver removed prints on the signed BOL
    // forever with nothing left that can retire it.
    const fetchMock = respondWith(200, { ok: true });
    await signInspection(
      session({
        damages: [
          mark({ id: 'live', remoteId: 'damage_server_live' }),
          mark({
            id: 'gone',
            removedAt: '2026-08-16T09:00:00.000Z',
            remoteId: 'damage_server_gone',
          }),
        ],
      }),
      'req-declare'
    );
    const form = fetchMock.mock.calls[0][1].body;
    expect(form.get('conditionMarksRemoved')).toBe('["damage_server_gone"]');
  });

  it('OMITS the field entirely when the driver removed nothing', async () => {
    // An ordinary signature puts exactly the bytes on the wire it always did,
    // and the server can still tell "declared nothing to remove" from "does not
    // speak this contract" — which are different facts on the legacy path.
    const fetchMock = respondWith(200, { ok: true });
    await signInspection(session({ damages: [mark()] }), 'req-nodeclare');
    const form = fetchMock.mock.calls[0][1].body;
    expect(form.get('conditionMarksRemoved')).toBeNull();
  });

  it('builds the declaration at SEND time, from the session it was handed', async () => {
    // Not at enqueue time, and the difference is the whole defect. `sync.ts`
    // reloads the session at the top of every loop iteration, so the set here
    // is the driver's state as of THIS attempt — including the removal made
    // after Finish, which `assertUnsigned` deliberately permits. Two calls, two
    // sessions, two different payloads: a value captured when the command was
    // minted could not produce this.
    const fetchMock = respondWith(200, { ok: true });
    const before = session({ damages: [mark({ remoteId: 'damage_server_1' })] });
    await signInspection(before, 'req-send-1');
    const after = session({
      damages: [
        mark({
          removedAt: '2026-08-16T09:05:00.000Z',
          remoteId: 'damage_server_1',
        }),
      ],
      conditionNoDamageAt: '2026-08-16T09:06:00.000Z',
    });
    await signInspection(after, 'req-send-2');
    expect(fetchMock.mock.calls[0][1].body.get('conditionMarksRemoved')).toBeNull();
    expect(fetchMock.mock.calls[1][1].body.get('conditionMarksRemoved')).toBe(
      '["damage_server_1"]'
    );
  });
});

describe('signInspection — the 422 the server has not turned on yet', () => {
  it('maps reason condition_not_attested to a RETRYABLE plain Error', async () => {
    // Shipped AHEAD of the server refusal on purpose. The client defence has to
    // be in the field before anything can send this reason, or the first build
    // that meets it converts a satisfiable refusal into a dead command.
    respondWith(422, {
      error: "Record the vehicle's condition before signing.",
      reason: 'condition_not_attested',
    });
    const error = await signInspection(
      session({ conditionNoDamageAt: '2026-08-16T09:00:00.000Z' }),
      'req-7'
    ).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ApiRequestError);
    expect(classifySyncFailure(error, 1).status).toBe('retryable');
  });

  it('leaves every OTHER 422 terminal', async () => {
    // A missing photo angle is a 422 too, and it is not this refusal. Widening
    // the map to "any 422" would launder a genuinely different failure.
    respondWith(422, {
      error: 'Capture every required photo angle before signing.',
      missingAngles: ['odometer'],
    });
    const error = await signInspection(
      session({ damages: [mark()] }),
      'req-8'
    ).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(ApiRequestError);
    expect(classifySyncFailure(error, 1).status).toBe('blocked');
  });

  it('leaves a 409 already-signed terminal', async () => {
    respondWith(409, { error: 'Already signed' });
    const error = await signInspection(
      session({ damages: [mark()] }),
      'req-9'
    ).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(ApiRequestError);
    expect(classifySyncFailure(error, 1).status).toBe('blocked');
  });
});

describe('signInspection — the legal name on the wire', () => {
  /**
   * D-2026-0909-9. The delivery of 2026-09-09 reached the server as
   * `consigneeName: "T"` while the phone displayed "Test Consignee": the send
   * read the name off the on-disk session, and a concurrent writer had regressed
   * it after the driver typed. The name is a fact stated at signing, so the send
   * must carry the one the command was minted with.
   */
  it('sends the name the command was minted with, not the session it drains', async () => {
    const fetchMock = respondWith(200, { ok: true });
    await signInspection(
      session({
        phase: 'Delivery',
        signerName: 'T',
        signatures: { consignee: 'file:///consignee.png' },
        conditionNoDamageAt: '2026-09-09T00:10:00.000Z',
      }),
      'req-name-1',
      undefined,
      'Test Consignee'
    );
    const form = fetchMock.mock.calls[0][1].body as FormData;
    expect(form.get('consigneeName')).toBe('Test Consignee');
  });

  it('sends the minted name on a pickup too', async () => {
    const fetchMock = respondWith(200, { ok: true });
    await signInspection(
      session({ signerName: 'J', conditionNoDamageAt: '2026-09-09T00:10:00.000Z' }),
      'req-name-2',
      undefined,
      'Jane Shipper'
    );
    const form = fetchMock.mock.calls[0][1].body as FormData;
    expect(form.get('consignorName')).toBe('Jane Shipper');
  });

  it('falls back to the session for a command queued before the stamp existed', async () => {
    // An install that upgrades into this build has sign commands already in its
    // outbox with no name on them. Refusing those, or sending an empty name,
    // would strand a signature that is already legally taken.
    const fetchMock = respondWith(200, { ok: true });
    await signInspection(
      session({
        signerName: 'Jane Shipper',
        conditionNoDamageAt: '2026-09-09T00:10:00.000Z',
      }),
      'req-name-3',
      undefined,
      null
    );
    const form = fetchMock.mock.calls[0][1].body as FormData;
    expect(form.get('consignorName')).toBe('Jane Shipper');
  });

  it('signs on the minted name even when the stored session lost it entirely', async () => {
    // The worst version of the same race: the store came back with an empty
    // name. The signature is still valid — the driver typed a name and readiness
    // gated on it — so the send proceeds on the stamp rather than refusing.
    const fetchMock = respondWith(200, { ok: true });
    await signInspection(
      session({ signerName: '', conditionNoDamageAt: '2026-09-09T00:10:00.000Z' }),
      'req-name-4',
      undefined,
      'Jane Shipper'
    );
    const form = fetchMock.mock.calls[0][1].body as FormData;
    expect(form.get('consignorName')).toBe('Jane Shipper');
  });

  it('still refuses when neither the command nor the session names anyone', async () => {
    const fetchMock = respondWith(200, { ok: true });
    await expect(
      signInspection(
        session({ signerName: '', conditionNoDamageAt: '2026-09-09T00:10:00.000Z' }),
        'req-name-5',
        undefined,
        '   '
      )
    ).rejects.toThrow('Inspection is not ready to sign.');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
