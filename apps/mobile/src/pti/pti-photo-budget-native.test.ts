import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { preparePtiPhotoWithinBudget } from './pti-photo-budget-native';

interface Output {
  size: number;
  bytesSize?: number;
  uri?: string;
  readError?: boolean;
  deleteError?: boolean;
  wrongFormat?: boolean;
}
interface RefRecord { id: number; width: number; height: number; releases: number }
interface ContextRecord { source: string | number; width: number | null; releases: number }

const native = vi.hoisted(() => ({
  width: 4000, height: 3000,
  outputs: [] as Output[],
  files: new Map<string, Output>(),
  refs: [] as RefRecord[],
  contexts: [] as ContextRecord[],
  saves: [] as { refId: number; format: string; compress: number }[],
  events: [] as string[],
  failDecode: false, failResize: false, failResizeAction: false, failSave: false,
}));

vi.mock('expo-file-system', () => ({
  Paths: { cache: { uri: 'file:///cache/' } },
  File: class {
    constructor(readonly uri: string) {}
    get exists() { return native.files.has(this.uri); }
    get size() { return native.files.get(this.uri)?.size ?? 0; }
    async bytes() {
      native.events.push(`read:${this.uri}`);
      const output = native.files.get(this.uri)!;
      if (output.readError) throw new Error('Native byte read failed.');
      const bytes = new Uint8Array(output.bytesSize ?? output.size);
      if (!output.wrongFormat) bytes.set([255, 216, 255]);
      return bytes;
    }
    delete() {
      native.events.push(`delete:${this.uri}`);
      if (native.files.get(this.uri)?.deleteError) throw new Error('Cache deletion failed.');
      native.files.delete(this.uri);
    }
  },
}));

vi.mock('expo-image-manipulator', () => {
  class ImageRef {
    record: RefRecord;
    constructor(readonly width: number, readonly height: number) {
      this.record = { id: native.refs.length, width, height, releases: 0 };
      native.refs.push(this.record);
    }
    release() { this.record.releases++; }
    async saveAsync(options: { format: string; compress: number }) {
      const index = native.saves.length;
      native.saves.push({ refId: this.record.id, ...options });
      if (native.failSave) throw new Error('Native JPEG save failed.');
      const output = native.outputs[index];
      if (!output) throw new Error(`Unexpected encoding attempt ${index + 1}`);
      const uri = output.uri ?? `file:///cache/prepared-${index}.jpg`;
      // An aliased URI models a bad native result pointer, not permission for
      // the test encoder to overwrite a durable original.
      if (!native.files.has(uri)) native.files.set(uri, output);
      native.events.push(`save:${uri}`);
      return { uri, width: this.width, height: this.height };
    }
  }
  return {
    SaveFormat: { JPEG: 'jpeg' },
    ImageManipulator: {
      manipulate(source: string | ImageRef) {
        const record: ContextRecord = {
          source: typeof source === 'string' ? source : source.record.id,
          width: null, releases: 0,
        };
        native.contexts.push(record);
        return {
          resize({ width }: { width: number }) {
            if (native.failResizeAction) throw new Error('Native resize action failed.');
            record.width = width;
          },
          release() { record.releases++; },
          async renderAsync() {
            if (typeof source === 'string') {
              if (native.failDecode) throw new Error('Native original render failed.');
              return new ImageRef(native.width, native.height);
            }
            if (native.failResize) throw new Error('Native resized render failed.');
            const width = record.width ?? source.width;
            return new ImageRef(width, Math.round(source.height * width / source.width));
          },
        };
      },
    },
  };
});

const ORIGINAL = 'file:///documents/pti-evidence/original.heic';
beforeEach(() => {
  native.width = 4000; native.height = 3000;
  native.outputs = [{ size: 800 }];
  native.files.clear();
  native.files.set(ORIGINAL, { size: 1_500_000 });
  native.refs = []; native.contexts = []; native.saves = []; native.events = [];
  native.failDecode = false; native.failResize = false; native.failResizeAction = false; native.failSave = false;
});
afterEach(() => vi.restoreAllMocks());

function expectReleasedAndOriginalKept() {
  expect(native.contexts.every((context) => context.releases === 1)).toBe(true);
  expect(native.refs.every((image) => image.releases === 1)).toBe(true);
  expect(native.events).not.toContain(`delete:${ORIGINAL}`);
  expect(native.files.has(ORIGINAL)).toBe(true);
  expect(native.files.get(ORIGINAL)?.size).toBe(1_500_000);
}

describe('native adaptive JPEG preparation', () => {
  it('stops at the first fitting candidate, loading its bytes before deleting the cache file', async () => {
    native.outputs = [{ size: 1400 }, { size: 800 }];
    const bytes = await preparePtiPhotoWithinBudget(ORIGINAL, 1000);
    expect(bytes.byteLength).toBe(800);
    expect([...bytes.subarray(0, 3)]).toEqual([255, 216, 255]);
    expect(native.saves.map((save) => save.compress)).toEqual([0.8, 0.72]);
    expect(native.contexts.map((context) => context.source)).toEqual([ORIGINAL, 0, 0]);
    expect(native.contexts.slice(1).map((context) => context.width)).toEqual([1920, 1600]);
    expect(native.events).toEqual([
      'save:file:///cache/prepared-0.jpg', 'delete:file:///cache/prepared-0.jpg',
      'save:file:///cache/prepared-1.jpg', 'read:file:///cache/prepared-1.jpg',
      'delete:file:///cache/prepared-1.jpg',
    ]);
    expect([...native.files.keys()]).toEqual([ORIGINAL]);
    expectReleasedAndOriginalKept();
  });

  it('accepts the exact byte budget and never makes a second attempt', async () => {
    native.outputs = [{ size: 1000 }];
    expect((await preparePtiPhotoWithinBudget(ORIGINAL, 1000)).byteLength).toBe(1000);
    expect(native.saves).toHaveLength(1);
    expectReleasedAndOriginalKept();
  });

  it('tries only the approved detail steps, each from the original, then refuses to degrade further', async () => {
    native.outputs = Array.from({ length: 4 }, () => ({ size: 1100 }));
    await expect(preparePtiPhotoWithinBudget(ORIGINAL, 1000)).rejects.toThrow(/supported image quality/);
    expect(native.contexts.slice(1).map((context) => context.width)).toEqual([1920, 1600, 1280, 960]);
    expect(native.contexts.slice(1).map((context) => context.source)).toEqual([0, 0, 0, 0]);
    expect(native.saves.map((save) => [save.format, save.compress])).toEqual([
      ['jpeg', 0.8], ['jpeg', 0.72], ['jpeg', 0.65], ['jpeg', 0.6],
    ]);
    expect([...native.files.keys()]).toEqual([ORIGINAL]);
    expectReleasedAndOriginalKept();
  });

  it('never upscales a small original even while trying lower JPEG qualities', async () => {
    native.width = 480; native.height = 640;
    native.outputs = [{ size: 1300 }, { size: 1200 }, { size: 1100 }, { size: 900 }];
    expect((await preparePtiPhotoWithinBudget(ORIGINAL, 1000)).byteLength).toBe(900);
    expect(native.contexts).toHaveLength(1);
    expect(native.saves.map((save) => save.refId)).toEqual([0, 0, 0, 0]);
    expect(native.refs.map(({ width, height }) => [width, height])).toEqual([[480, 640]]);
    expectReleasedAndOriginalKept();
  });

  it('uses the long edge for portrait photographs', async () => {
    native.width = 3000; native.height = 4000;
    await preparePtiPhotoWithinBudget(ORIGINAL, 1000);
    expect(native.contexts[1].width).toBe(1440);
    expect(native.refs[1]).toMatchObject({ width: 1440, height: 1920 });
    expectReleasedAndOriginalKept();
  });

  it.each(['failDecode', 'failResize', 'failResizeAction', 'failSave'] as const)('releases every acquired context/ref after %s', async (failure) => {
    native[failure] = true;
    await expect(preparePtiPhotoWithinBudget(ORIGINAL, 1000)).rejects.toThrow(/Native/);
    expectReleasedAndOriginalKept();
    expect([...native.files.keys()]).toEqual([ORIGINAL]);
  });

  it('cleans a temporary output and releases references when loading its bytes fails', async () => {
    native.outputs = [{ size: 800, readError: true }];
    await expect(preparePtiPhotoWithinBudget(ORIGINAL, 1000)).rejects.toThrow(/byte read failed/);
    expect(native.events.slice(-2)).toEqual(['read:file:///cache/prepared-0.jpg', 'delete:file:///cache/prepared-0.jpg']);
    expect([...native.files.keys()]).toEqual([ORIGINAL]);
    expectReleasedAndOriginalKept();
  });

  it('rechecks loaded bytes after stat and continues when the cache file grew', async () => {
    native.outputs = [{ size: 800, bytesSize: 1200 }, { size: 700 }];
    expect((await preparePtiPhotoWithinBudget(ORIGINAL, 1000)).byteLength).toBe(700);
    expect(native.saves).toHaveLength(2);
    expect([...native.files.keys()]).toEqual([ORIGINAL]);
    expectReleasedAndOriginalKept();
  });

  it('returns valid bytes and warns when cache cleanup fails', async () => {
    native.outputs = [{ size: 800, deleteError: true }];
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await preparePtiPhotoWithinBudget(ORIGINAL, 1000)).byteLength).toBe(800);
    expect(warning).toHaveBeenCalledOnce();
    expectReleasedAndOriginalKept();
  });

  it.each([ORIGINAL, 'file:///documents/another-photo.jpg'])(
    'refuses to clean output outside a distinct cache sibling: %s', async (uri) => {
      native.outputs = [{ size: 800, uri }];
      await expect(preparePtiPhotoWithinBudget(ORIGINAL, 1000)).rejects.toThrow(/separate cache file/);
      expect(native.events.some((event) => event.startsWith('delete:'))).toBe(false);
      expectReleasedAndOriginalKept();
    }
  );

  it('refuses non-JPEG output while still cleaning only its temporary file', async () => {
    native.outputs = [{ size: 800, wrongFormat: true }];
    await expect(preparePtiPhotoWithinBudget(ORIGINAL, 1000)).rejects.toThrow(/did not produce a JPEG/);
    expect([...native.files.keys()]).toEqual([ORIGINAL]);
    expectReleasedAndOriginalKept();
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('refuses invalid byte allowance %s before opening the original', async (budget) => {
    await expect(preparePtiPhotoWithinBudget(ORIGINAL, budget)).rejects.toThrow(/positive whole number/);
    expect(native.contexts).toEqual([]);
    expect(native.saves).toEqual([]);
  });
});
