import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convertFormDataAsync } from 'expo/src/winter/fetch/convertFormData';
import type { MultipartFilePart } from '@/lib/multipart-file';
import { PTI_SUBMIT_MAX_BYTES } from '@billingclerk/shared/pti-evidence-limits';
import { ptiTemplateSeed } from '@billingclerk/shared/pti-templates';
import { answerKey, type PtiSubmissionItem } from './pti-domain';
import { ensureCommand, type PtiDraft, type PtiStore } from './pti-store';

/**
 * The two OPTIONAL multipart parts the redesign added — the 396.13(b) prior
 * review certification and the walk's zone timings.
 *
 * Both are new on the wire, and both must be ABSENT when the driver did not
 * produce one: `priorReview: null` means no review happened, and sending an
 * empty object would certify one that did not. `zoneTimings: []` is silence,
 * not a measurement of zero. A server that predates the redesign must also
 * keep accepting the submission, which it only does while these parts stay
 * optional (C-65 expand/contract).
 */

const sent = vi.hoisted(() => ({
  forms: [] as FormData[], files: new Map<string, Uint8Array>(), reads: [] as string[],
  prepare: vi.fn<(uri: string, maxBytes: number) => Promise<Uint8Array>>(),
}));
vi.mock('./pti-photo-budget-native', () => ({ preparePtiPhotoWithinBudget: sent.prepare }));

// ensureCommand is a pure store writer; its native storage dependency is not
// exercised by the manifest identity comparison below.
vi.mock('expo-sqlite/kv-store', () => ({ default: {} }));

vi.mock('@/lib/api', () => ({
  apiRequest: vi.fn(async (_path: string, _schema: unknown, init?: RequestInit) => {
    sent.forms.push(init?.body as FormData);
    return { ok: true, replayed: false, inspection: { id: 'insp-1' } };
  }),
}));

vi.mock('expo-file-system', () => ({ File: class {
  constructor(readonly uri: string) {}
  get exists() { return sent.files.has(this.uri); }
  get size() { return sent.files.get(this.uri)?.byteLength ?? 0; }
  async bytes() {
    sent.reads.push(this.uri);
    const bytes = sent.files.get(this.uri);
    if (!bytes) throw new Error(`Missing native file: ${this.uri}`);
    return bytes;
  }
} }));

// Like the native FormData patched by Expo, retain custom bytes() parts as
// objects. The REAL Expo serializer below proves their actual wire behavior.
class RuntimeFormData {
  private readonly parts: [string, unknown][] = [];
  append(name: string, value: unknown) { this.parts.push([name, typeof value === 'object' ? value : String(value)]); }
  get(name: string) { return this.parts.find(([key]) => key === name)?.[1] ?? null; }
  *entries() { yield* this.parts; }
}

const { submitPti, uploadPtiPhoto } = await import('./pti-transport');

const JPEG = new Uint8Array([255, 216, 255, 224, 71, 72]);
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 73, 74]);

function draft(overrides: Partial<PtiDraft> = {}): PtiDraft {
  return {
    key: 'PreTrip',
    type: 'PreTrip',
    templateId: 'template-1',
    clientMutationId: 'mut-1',
    startedAt: '2026-09-09T11:00:00.000Z',
    completedAt: '2026-09-09T11:20:00.000Z',
    retiredAt: null,
    unfiledAt: null,
    truckId: 'truck-1',
    trailerId: null,
    tripId: null,
    equipmentLabel: 'Truck 101',
    shiftDate: '2026-09-09',
    timeZone: 'America/New_York',
    odometer: null,
    answers: {},
    priorReview: null,
    zoneTimings: [],
    photos: [],
    signatureUri: 'file:///signature.png',
    lat: null,
    lng: null,
    inspectionId: null,
    updatedAt: '2026-09-09T11:20:00.000Z',
    ...overrides,
  };
}

const ITEMS: PtiSubmissionItem[] = [
  { sectionKey: 'cab_running', itemKey: 'air_brakes', result: 'Pass' },
];

beforeEach(() => {
  sent.forms.length = 0;
  sent.files.clear();
  sent.reads.length = 0;
  sent.prepare.mockReset().mockRejectedValue(new Error('Supported quality floor exhausted.'));
  sent.files.set('file:///signature.png', PNG);
  vi.stubGlobal('FormData', RuntimeFormData);
});
afterEach(() => vi.unstubAllGlobals());

describe('submitPti: the new optional parts', () => {
  it('attaches every manifest file and reuses ensureCommand’s stable per-photo request IDs on retry', async () => {
    const input = draft({ photos: [
      {
        id: 'photo-one', sectionKey: 'cab_running', itemKey: 'air_brakes',
        localUri: 'file:///evidence/brakes.jpg', status: 'queued', attempts: 0, remoteId: null, error: null,
      },
      {
        id: 'photo-two', sectionKey: 'walk_around', itemKey: 'tires',
        localUri: 'file:///evidence/tires.jpg', status: 'failed', attempts: 2, remoteId: null, error: 'Prior timeout',
      },
    ] });
    sent.files.set(input.photos[0].localUri, JPEG);
    sent.files.set(input.photos[1].localUri, PNG);
    const store: PtiStore = { version: 2, drafts: { PreTrip: input }, commands: {}, lastAcknowledged: {} };
    const commandIds = input.photos.map((photo) =>
      ensureCommand(store, input, 'upload-photo', photo.id, input.clientMutationId).requestId);
    await submitPti(input, ITEMS);
    await submitPti(input, ITEMS);
    const firstManifest = sent.forms[0].get('photos');
    expect(sent.forms[1].get('photos')).toBe(firstManifest);
    expect(typeof firstManifest).toBe('string');
    const manifest = JSON.parse(firstManifest as string) as {
      sectionKey: string; itemKey: string; clientMutationId: string; fileField: string;
    }[];
    expect(manifest).toHaveLength(input.photos.length);
    expect(new Set(manifest.map((entry) => entry.clientMutationId)).size).toBe(input.photos.length);
    for (const [index, entry] of manifest.entries()) {
      const photo = input.photos[index];
      expect(entry).toEqual({
        sectionKey: photo.sectionKey, itemKey: photo.itemKey,
        clientMutationId: commandIds[index], fileField: `photo_${index}`,
      });
      const file = sent.forms[0].get(entry.fileField);
      const part = file as unknown as MultipartFilePart;
      expect(part.name).toBe(`${photo.id}.${index === 0 ? 'jpg' : 'png'}`);
      expect(part.type).toBe(index === 0 ? 'image/jpeg' : 'image/png');
      expect(await part.bytes()).toEqual(sent.files.get(photo.localUri));
    }
    const signature = sent.forms[0].get('signature') as unknown as MultipartFilePart;
    expect(signature.name).toBe('signature.png');
    expect(signature.type).toBe('image/png');
    const wire = new TextDecoder('latin1').decode((await convertFormDataAsync(sent.forms[0])).body);
    expect(wire).toContain('name="photo_0"; filename="photo-one.jpg"');
    expect(wire).toContain('name="photo_1"; filename="photo-two.png"');
    expect(wire).toContain('content-type: image/jpeg');
    expect(wire).toContain('content-type: image/png');
    expect(wire).toContain(new TextDecoder('latin1').decode(JPEG));
    expect(wire).toContain(new TextDecoder('latin1').decode(PNG));
    expect(sent.prepare).not.toHaveBeenCalled();
  });

  it('preserves the existing JPEG multipart contract for later standalone uploads', async () => {
    const photo = {
      id: 'later-photo', sectionKey: 'walk_around', itemKey: 'tires',
      localUri: 'file:///evidence/tire.jpg', status: 'queued' as const,
      attempts: 0, remoteId: null, error: null,
    };
    sent.files.set(photo.localUri, JPEG);
    await uploadPtiPhoto('inspection-1', photo, 'stable-photo-request');
    expect(sent.forms[0].get('clientMutationId')).toBe('stable-photo-request');
    const wire = new TextDecoder('latin1').decode((await convertFormDataAsync(sent.forms[0])).body);
    expect(wire).toContain('name="file"; filename="tires.jpg"');
    expect(wire).toContain('content-type: image/jpeg');
    expect(wire).toContain(new TextDecoder('latin1').decode(JPEG));
  });

  it('blocks the initial submit for unsupported photos while preserving the prior late-upload path', async () => {
    const photo = {
      id: 'heic-photo', sectionKey: 'walk_around', itemKey: 'tires',
      localUri: 'file:///evidence/hidden-heic.jpg', status: 'queued' as const,
      attempts: 0, remoteId: null, error: null,
    };
    sent.files.set(photo.localUri, new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 104, 101, 105, 99]));
    await expect(submitPti(draft({ photos: [photo] }), ITEMS)).rejects.toMatchObject({
      body: { reason: 'photo_preparation_required' },
    });
    expect(sent.forms).toEqual([]);
    // Accepted legacy reports already have their own upload/recovery lifecycle;
    // initial-submit preparation must not create a new local refusal there.
    await uploadPtiPhoto('inspection-1', photo, 'request-1');
    expect(sent.forms).toHaveLength(1);
    expect(sent.forms[0].get('clientMutationId')).toBe('request-1');
    const part = sent.forms[0].get('file') as unknown as MultipartFilePart;
    expect(part.name).toBe('tires.jpg');
    expect(part.type).toBe('image/jpeg');
    expect(await part.bytes()).toEqual(sent.files.get(photo.localUri));
  });

  it('sends neither part when the driver produced neither', async () => {
    await submitPti(draft(), ITEMS);
    const form = sent.forms[0];
    expect(form.get('priorReview')).toBeNull();
    expect(form.get('zoneTimings')).toBeNull();
    // The parts that were always required are still there.
    expect(form.get('items')).toBe(JSON.stringify(ITEMS));
    expect(form.get('clientMutationId')).toBe('mut-1');
  });

  it('sends priorReview as a JSON STRING when the gate was passed', async () => {
    await submitPti(
      draft({
        answers: {
          [answerKey('walk_around', 'suspension_frame')]: {
            result: 'Fail',
            note: 'Carried forward: weeping',
            severity: 'Minor',
          },
        },
        priorReview: {
          inspectionId: 'prior-1',
          dispositions: [
            {
              defectId: 'defect-1',
              disposition: 'Confirmed',
              sectionKey: 'walk_around',
              itemKey: 'lights_reflectors',
            },
            {
              defectId: 'defect-2',
              disposition: 'StillPresent',
              sectionKey: 'walk_around',
              itemKey: 'suspension_frame',
            },
          ],
        },
      }),
      ITEMS
    );
    const part = sent.forms[0].get('priorReview');
    expect(typeof part).toBe('string');
    // The local `sectionKey`/`itemKey` bookkeeping never reaches the wire.
    expect(JSON.parse(part as string)).toEqual({
      inspectionId: 'prior-1',
      dispositions: [
        { defectId: 'defect-1', disposition: 'Confirmed' },
        { defectId: 'defect-2', disposition: 'StillPresent' },
      ],
    });
  });

  it('never sends a StillPresent the items contradict (F3)', async () => {
    // The driver said "still present" at the gate and then cleared the row in
    // the walk — or "All clear" filled it. Sending the stored choice earns a
    // NON-RETRYABLE `invalid_prior_review` on a signed DVIR.
    await submitPti(
      draft({
        answers: {
          [answerKey('walk_around', 'suspension_frame')]: {
            result: 'Pass',
            note: null,
            severity: null,
          },
        },
        priorReview: {
          inspectionId: 'prior-1',
          dispositions: [
            {
              defectId: 'defect-2',
              disposition: 'StillPresent',
              sectionKey: 'walk_around',
              itemKey: 'suspension_frame',
            },
          ],
        },
      }),
      ITEMS
    );
    expect(JSON.parse(sent.forms[0].get('priorReview') as string)).toEqual({
      inspectionId: 'prior-1',
      dispositions: [{ defectId: 'defect-2', disposition: 'Confirmed' }],
    });
  });

  it('promotes to StillPresent when the walk found the defect after all (F3)', async () => {
    await submitPti(
      draft({
        answers: {
          [answerKey('walk_around', 'tires')]: {
            result: 'Fail',
            note: 'still down to 3/32',
            severity: 'NeedsRepair',
          },
        },
        priorReview: {
          inspectionId: 'prior-1',
          dispositions: [
            {
              defectId: 'defect-3',
              disposition: 'Confirmed',
              sectionKey: 'walk_around',
              itemKey: 'tires',
            },
          ],
        },
      }),
      ITEMS
    );
    expect(JSON.parse(sent.forms[0].get('priorReview') as string)).toEqual({
      inspectionId: 'prior-1',
      dispositions: [{ defectId: 'defect-3', disposition: 'StillPresent' }],
    });
  });

  it('forces Confirmed for an entry written before the item address existed', async () => {
    await submitPti(
      draft({
        answers: {},
        priorReview: {
          inspectionId: 'prior-1',
          dispositions: [
            {
              defectId: 'legacy',
              disposition: 'StillPresent',
              sectionKey: '',
              itemKey: '',
            },
          ],
        },
      }),
      ITEMS
    );
    expect(JSON.parse(sent.forms[0].get('priorReview') as string)).toEqual({
      inspectionId: 'prior-1',
      dispositions: [{ defectId: 'legacy', disposition: 'Confirmed' }],
    });
  });

  it('sends zoneTimings as a JSON STRING once a zone has been walked', async () => {
    await submitPti(
      draft({
        zoneTimings: [
          {
            zoneKey: 'cab_running',
            enteredAt: '2026-09-09T11:00:00.000Z',
            clearedAt: '2026-09-09T11:00:31.000Z',
          },
        ],
      }),
      ITEMS
    );
    const part = sent.forms[0].get('zoneTimings');
    expect(typeof part).toBe('string');
    expect(JSON.parse(part as string)).toEqual([
      {
        zoneKey: 'cab_running',
        enteredAt: '2026-09-09T11:00:00.000Z',
        clearedAt: '2026-09-09T11:00:31.000Z',
      },
    ]);
  });

  it('drops a zone the driver never closed — one null clearedAt 400s the lot (F4)', async () => {
    await submitPti(
      draft({
        zoneTimings: [
          {
            zoneKey: 'cab_running',
            enteredAt: '2026-09-09T11:00:00.000Z',
            clearedAt: '2026-09-09T11:00:31.000Z',
          },
          {
            zoneKey: 'securement_height',
            enteredAt: '2026-09-09T11:04:00.000Z',
            clearedAt: null,
          },
        ],
      }),
      ITEMS
    );
    expect(JSON.parse(sent.forms[0].get('zoneTimings') as string)).toEqual([
      {
        zoneKey: 'cab_running',
        enteredAt: '2026-09-09T11:00:00.000Z',
        clearedAt: '2026-09-09T11:00:31.000Z',
      },
    ]);
  });

  it('sends no zoneTimings part at all when every row is still open (F4)', async () => {
    await submitPti(
      draft({
        zoneTimings: [
          {
            zoneKey: 'cab_running',
            enteredAt: '2026-09-09T11:00:00.000Z',
            clearedAt: null,
          },
        ],
      }),
      ITEMS
    );
    expect(sent.forms[0].get('zoneTimings')).toBeNull();
  });

  it('still refuses to submit without a signature — the client half of the 400', async () => {
    await expect(submitPti(draft({ signatureUri: null }), ITEMS)).rejects.toThrow(
      /signature is required/i
    );
    expect(sent.forms).toHaveLength(0);
  });
});

function jpeg(size: number) { const bytes = new Uint8Array(size); bytes.set(JPEG); return bytes; }
function photoBatch(items: PtiSubmissionItem[], size: number) {
  return items.map((item, index) => {
    const photo = {
      id: `budget-photo-${index}`, sectionKey: item.sectionKey, itemKey: item.itemKey,
      localUri: `file:///evidence/budget-${index}.jpg`, status: 'queued' as const,
      attempts: 0, remoteId: null, error: null,
    };
    sent.files.set(photo.localUri, jpeg(size));
    return photo;
  });
}

async function assertBudgetedWire(input: PtiDraft) {
  const form = sent.forms[0];
  const serialized = await convertFormDataAsync(form);
  expect(serialized.body.byteLength).toBeLessThanOrEqual(PTI_SUBMIT_MAX_BYTES);
  const manifest = JSON.parse(form.get('photos') as string) as {
    sectionKey: string; itemKey: string; clientMutationId: string; fileField: string;
  }[];
  expect(manifest).toHaveLength(input.photos.length);
  const store: PtiStore = { version: 2, drafts: { PreTrip: input }, commands: {}, lastAcknowledged: {} };
  for (const [index, photo] of input.photos.entries()) {
    expect(manifest[index]).toEqual({
      sectionKey: photo.sectionKey, itemKey: photo.itemKey, fileField: `photo_${index}`,
      clientMutationId: ensureCommand(store, input, 'upload-photo', photo.id, input.clientMutationId).requestId,
    });
    const part = form.get(manifest[index].fileField) as unknown as MultipartFilePart;
    expect(part.type).toBe('image/jpeg');
    expect(part.name).toBe(`${photo.id}.jpg`);
    expect((await part.bytes()).length).toBeGreaterThan(0);
  }
  return serialized.body.byteLength;
}

describe('initial PTI submission: the actual serialized request budget', () => {
  it('prepares four 1.5 MB photos into one request below 4 MB without dropping evidence', async () => {
    const photos = photoBatch(Array.from({ length: 4 }, () => ITEMS[0]), 1_500_000);
    const originals = photos.map((photo) => createHash('sha256').update(sent.files.get(photo.localUri)!).digest('hex'));
    sent.prepare.mockImplementation(async (_uri, quota) => jpeg(quota));
    const input = draft({ photos });
    await submitPti(input, ITEMS);
    expect(sent.prepare).toHaveBeenCalledTimes(4);
    expect(sent.reads).toEqual([]);
    const wireSize = await assertBudgetedWire(input);
    expect(wireSize).toBeGreaterThan(3_700_000);
    expect(photos.map((photo) => createHash('sha256').update(sent.files.get(photo.localUri)!).digest('hex'))).toEqual(originals);
  });

  it('retains every real v2 Fail item and its stable photo identity across a 19-photo batch', async () => {
    const items: PtiSubmissionItem[] = ptiTemplateSeed('CarHaulTruck').sections.flatMap((section) =>
      section.items.map((item) => ({
        sectionKey: section.key, itemKey: item.key, result: 'Fail' as const,
        note: 'Visible defect recorded at this location.', severity: 'NeedsRepair' as const,
      })));
    expect(items).toHaveLength(19);
    const input = draft({ photos: photoBatch(items, 300_000) });
    sent.prepare.mockImplementation(async (_uri, quota) => jpeg(quota));
    await submitPti(input, items);
    expect(sent.prepare).toHaveBeenCalledTimes(19);
    await assertBudgetedWire(input);
    expect(JSON.parse(sent.forms[0].get('items') as string)).toEqual(items);
  });

  it('subtracts actual UTF-8 fields including the manifest for 200 Unicode-heavy items', async () => {
    const items: PtiSubmissionItem[] = Array.from({ length: 200 }, (_, index) => ({
      sectionKey: 'cab_running', itemKey: `item-${index}`, result: 'Fail',
      note: '🚚'.repeat(1000), severity: 'NeedsRepair',
    }));
    const input = draft({ photos: photoBatch(items.slice(0, 4), 1_500_000) });
    sent.prepare.mockImplementation(async (_uri, quota) => jpeg(quota));
    await submitPti(input, items);
    await assertBudgetedWire(input);
    const encoder = new TextEncoder();
    const stringBytes = Array.from(sent.forms[0].entries()).reduce((sum, [name, value]) =>
      sum + (typeof value === 'string' ? encoder.encode(name).length + encoder.encode(value).length : 0), 0);
    expect(stringBytes).toBeGreaterThan(800_000);
    expect(sent.prepare.mock.calls.reduce((sum, [, quota]) => sum + quota, 0))
      .toBe(PTI_SUBMIT_MAX_BYTES - 256 * 1024 - PNG.length - stringBytes);
  });

  it('does not send a partial inspection when supported quality cannot fit all photos', async () => {
    const photos = photoBatch(Array.from({ length: 4 }, () => ITEMS[0]), 1_500_000);
    const originals = photos.map((photo) => createHash('sha256').update(sent.files.get(photo.localUri)!).digest('hex'));
    sent.prepare.mockImplementationOnce(async (_uri, quota) => jpeg(quota));
    await expect(submitPti(draft({ photos }), ITEMS)).rejects.toMatchObject({
      status: 422, body: { reason: 'photo_preparation_required' },
    });
    expect(sent.prepare).toHaveBeenCalledTimes(2);
    expect(sent.forms).toEqual([]);
    expect(sent.reads).toEqual([]);
    expect(photos.map((photo) => createHash('sha256').update(sent.files.get(photo.localUri)!).digest('hex'))).toEqual(originals);
  });
});
