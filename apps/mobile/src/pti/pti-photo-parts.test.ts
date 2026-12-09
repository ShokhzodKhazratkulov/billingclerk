import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api-error';
import {
  PTI_PHOTO_CAP, PTI_SUBMIT_MAX_BYTES, PTI_SUBMIT_PHOTO_MAX_BYTES,
} from '@billingclerk/shared/pti-evidence-limits';
import type { PtiQueuedPhoto } from './pti-store';
import { preparePtiPhotoParts, ptiPhotoMediaType } from './pti-photo-parts';

type StoredFile = { bytes: Uint8Array; size?: number; statError?: boolean; readError?: boolean; onRead?: () => void };
const disk = vi.hoisted(() => ({
  files: new Map<string, StoredFile>(), reads: [] as string[], deleted: [] as string[],
  prepare: vi.fn<(uri: string, maxBytes: number) => Promise<Uint8Array>>(),
}));
vi.mock('./pti-photo-budget-native', () => ({ preparePtiPhotoWithinBudget: disk.prepare }));
vi.mock('expo-file-system', () => ({ File: class {
  constructor(readonly uri: string) {}
  get exists() { return disk.files.has(this.uri); }
  get size() {
    const file = disk.files.get(this.uri);
    if (file?.statError) throw new Error('Native stat failed.');
    return file?.size ?? file?.bytes.byteLength ?? 0;
  }
  async bytes() {
    disk.reads.push(this.uri);
    const file = disk.files.get(this.uri);
    if (!file || file.readError) throw new Error('Native read failed.');
    file.onRead?.();
    return file.bytes;
  }
  delete() { disk.deleted.push(this.uri); disk.files.delete(this.uri); }
} }));

const JPEG = new Uint8Array([255, 216, 255, 224, 71, 72]);
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 73, 74]);
const WEBP = new Uint8Array([82, 73, 70, 70, 20, 0, 0, 0, 87, 69, 66, 80, 75, 76]);
const HEIC = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 104, 101, 105, 99]);
const ALLOWANCE = PTI_SUBMIT_MAX_BYTES - 256 * 1024;

function jpeg(size: number) { const bytes = new Uint8Array(size); bytes.set(JPEG); return bytes; }
function photo(id = 'photo-1', localUri = `file:///saved/${id}.jpg`): PtiQueuedPhoto {
  return { id, localUri, sectionKey: 'walk_around', itemKey: 'tires', status: 'queued', attempts: 0, remoteId: null, error: null };
}
function storePhoto(bytes: Uint8Array, overrides: Partial<StoredFile> = {}) {
  const entry = photo();
  disk.files.set(entry.localUri, { bytes, ...overrides });
  return entry;
}
async function expectRepairFailure(operation: Promise<unknown>) {
  try { await operation; expect.fail('Expected a named photo preparation failure.'); }
  catch (error) {
    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error).toMatchObject({ status: 422, body: { reason: 'photo_preparation_required' } });
  }
  expect(disk.deleted).toEqual([]);
}
beforeEach(() => {
  disk.files.clear(); disk.reads = []; disk.deleted = [];
  disk.prepare.mockReset().mockRejectedValue(new Error('The supported quality floor cannot fit.'));
});

describe('actual PTI photo bytes at the upload boundary', () => {
  it.each([
    ['image/jpeg', 'jpg', JPEG], ['image/png', 'png', PNG], ['image/webp', 'webp', WEBP],
  ] as const)('preserves fitting byte-derived %s even when the original filename lies', async (type, extension, bytes) => {
    const entry = storePhoto(bytes);
    const [part] = await preparePtiPhotoParts([entry]);
    expect(part.type).toBe(type);
    expect(part.name).toBe(`${entry.id}.${extension}`);
    expect(await part.bytes()).toBe(bytes);
    expect(await part.bytes()).toBe(bytes);
    expect(disk.reads).toEqual([entry.localUri]);
    expect(disk.prepare).not.toHaveBeenCalled();
    expect(disk.files.get(entry.localUri)?.bytes).toBe(bytes);
    expect(disk.deleted).toEqual([]);
  });

  it('preserves every original format in an already-fitting mixed batch', async () => {
    const bytes = [JPEG, PNG, WEBP];
    const photos = bytes.map((buffer, index) => {
      const entry = photo(`mixed-${index}`);
      disk.files.set(entry.localUri, { bytes: buffer });
      return entry;
    });
    const parts = await preparePtiPhotoParts(photos);
    expect(parts.map((part) => part.type)).toEqual(['image/jpeg', 'image/png', 'image/webp']);
    for (const [index, part] of parts.entries()) expect(await part.bytes()).toBe(bytes[index]);
    expect(disk.prepare).not.toHaveBeenCalled();
  });

  it('rejects small HEIC disguised as JPG and does not delete the original', async () => {
    const entry = storePhoto(HEIC);
    expect(ptiPhotoMediaType(HEIC)).toBeNull();
    await expectRepairFailure(preparePtiPhotoParts([entry]));
    expect(disk.files.get(entry.localUri)?.bytes).toBe(HEIC);
    expect(disk.prepare).not.toHaveBeenCalled();
  });

  it.each([new Uint8Array(), new Uint8Array([137, 80]), new Uint8Array([82, 73, 70, 70])])(
    'rejects empty/truncated signatures %j', async (bytes) => {
      expect(ptiPhotoMediaType(bytes)).toBeNull();
      await expectRepairFailure(preparePtiPhotoParts([storePhoto(bytes)]));
    }
  );

  it('stats every photo before reading or preparing any part', async () => {
    const first = storePhoto(JPEG, { size: PTI_SUBMIT_PHOTO_MAX_BYTES + 1 });
    await expectRepairFailure(preparePtiPhotoParts([first, photo('missing')]));
    expect(disk.reads).toEqual([]);
    expect(disk.prepare).not.toHaveBeenCalled();
  });

  it.each([{ statError: true }, { readError: true }])('classifies native file failures as repairable: %j', async (failure) => {
    await expectRepairFailure(preparePtiPhotoParts([storePhoto(JPEG, failure)]));
  });

  it('prepares oversized sources natively without allocating their original byte buffers', async () => {
    const entry = storePhoto(HEIC, { size: PTI_SUBMIT_PHOTO_MAX_BYTES + 1 });
    const prepared = jpeg(512);
    disk.prepare.mockResolvedValue(prepared);
    const [part] = await preparePtiPhotoParts([entry]);
    expect(disk.prepare).toHaveBeenCalledOnce();
    expect(disk.prepare).toHaveBeenCalledWith(entry.localUri, ALLOWANCE);
    expect(disk.reads).toEqual([]);
    expect(part.type).toBe('image/jpeg');
    expect(await part.bytes()).toBe(prepared);
    expect(disk.files.get(entry.localUri)?.bytes).toBe(HEIC);
    expect(disk.deleted).toEqual([]);
  });

  it('preserves a batch that fits exactly without native recompression', async () => {
    const entry = storePhoto(jpeg(ALLOWANCE));
    const [part] = await preparePtiPhotoParts([entry]);
    expect((await part.bytes()).length).toBe(ALLOWANCE);
    expect(disk.prepare).not.toHaveBeenCalled();
  });

  it('reserves small originals before fair division, regardless of their input position', async () => {
    const entries = [photo('large-a'), photo('small'), photo('large-b')];
    disk.files.set(entries[0].localUri, { bytes: JPEG, size: 8_000_000 });
    disk.files.set(entries[1].localUri, { bytes: PNG });
    disk.files.set(entries[2].localUri, { bytes: JPEG, size: 8_000_000 });
    disk.files.set('file:///signature.png', { bytes: PNG });
    disk.prepare.mockImplementation(async (_uri, quota) => jpeg(quota));
    const textBytes = 350_000;
    const parts = await preparePtiPhotoParts(entries, 'file:///signature.png', textBytes);
    const remaining = ALLOWANCE - PNG.length - textBytes - PNG.length;
    expect(disk.prepare.mock.calls).toEqual([
      [entries[0].localUri, Math.floor(remaining / 2)],
      [entries[2].localUri, Math.ceil(remaining / 2)],
    ]);
    expect(parts.map((part) => part.name)).toEqual(['large-a.jpg', 'small.png', 'large-b.jpg']);
    expect(await parts[1].bytes()).toBe(PNG);
    expect(disk.reads).toEqual([entries[1].localUri]);
    expect(disk.deleted).toEqual([]);
  });

  it('rejects an unsupported small original before spending time preparing large photos', async () => {
    const large = storePhoto(JPEG, { size: 8_000_000 });
    const small = photo('small-heic');
    disk.files.set(small.localUri, { bytes: HEIC });
    await expectRepairFailure(preparePtiPhotoParts([large, small]));
    expect(disk.prepare).not.toHaveBeenCalled();
  });

  it('rechecks actual bytes after native stat, catching a file that grew', async () => {
    const entry = storePhoto(jpeg(4096), { size: 1024 });
    await expectRepairFailure(preparePtiPhotoParts([entry]));
    expect(disk.reads).toEqual([entry.localUri]);
  });

  it('rejects a source removed during its read', async () => {
    const entry = storePhoto(JPEG, { onRead: () => disk.files.clear() });
    await expectRepairFailure(preparePtiPhotoParts([entry]));
  });

  it('rejects a large source replaced while native preparation runs', async () => {
    const entry = storePhoto(JPEG, { size: 8_000_000 });
    disk.prepare.mockImplementation(async () => {
      disk.files.set(entry.localUri, { bytes: PNG });
      return JPEG;
    });
    await expectRepairFailure(preparePtiPhotoParts([entry]));
    expect(disk.files.get(entry.localUri)?.bytes).toBe(PNG);
  });

  it('keeps originals after exhausting supported native quality candidates', async () => {
    const entry = storePhoto(JPEG, { size: 8_000_000 });
    await expectRepairFailure(preparePtiPhotoParts([entry]));
    expect(disk.prepare).toHaveBeenCalledOnce();
    expect(disk.files.get(entry.localUri)?.bytes).toBe(JPEG);
    expect(disk.reads).toEqual([]);
  });

  it.each(['oversized', 'empty', 'png'] as const)('rejects an invalid native result: %s', async (kind) => {
    const entry = storePhoto(JPEG, { size: 8_000_000 });
    disk.prepare.mockImplementation(async (_uri, quota) => kind === 'oversized' ? jpeg(quota + 1) : kind === 'empty' ? new Uint8Array() : PNG);
    await expectRepairFailure(preparePtiPhotoParts([entry]));
  });

  it('rejects an unreadable signature with the same explicit recovery code', async () => {
    await expectRepairFailure(preparePtiPhotoParts([storePhoto(JPEG)], 'file:///missing-signature.png'));
    expect(disk.reads).toEqual([]);
  });

  it('budgets signature and text even for inspections with no photos', async () => {
    disk.files.set('file:///signature.png', { bytes: PNG });
    await expectRepairFailure(preparePtiPhotoParts([], 'file:///signature.png', ALLOWANCE - PNG.length));
    expect(disk.prepare).not.toHaveBeenCalled();
  });

  it.each([-1, NaN, 1.1])('rejects an invalid measured text size: %s', async (size) => {
    await expectRepairFailure(preparePtiPhotoParts([], undefined, size));
  });

  it('enforces the total photo count before opening files', async () => {
    const photos = Array.from({ length: PTI_PHOTO_CAP + 1 }, (_, index) => photo(`photo-${index}`));
    for (const entry of photos) disk.files.set(entry.localUri, { bytes: JPEG });
    await expectRepairFailure(preparePtiPhotoParts(photos));
    expect(disk.reads).toEqual([]);
    expect(disk.prepare).not.toHaveBeenCalled();
  });
});
