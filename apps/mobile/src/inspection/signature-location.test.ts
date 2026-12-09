/**
 * Where the signature says it happened.
 *
 * Split out of `finish-contract.test.ts` at the 600-line ceiling, by SUBJECT:
 * this file owns the coordinate and its provenance, that one owns the finish
 * ordering. The `vi.mock` preamble is file-scoped and has to be duplicated,
 * which is the accepted cost the repo already pays in
 * `condition-closeup-handoff.test.ts`.
 *
 * Why this is its own subject at all: a coordinate on a bill of lading is read
 * as "where this vehicle was signed for". The device hands back a LAST-KNOWN
 * fix, so without a bound and a timestamp a cached position from another city
 * prints identically to one taken at the dock — and for a claim a wrong
 * coordinate is worse than a missing one, because it impeaches the whole record.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  signatureLocation,
  SIGNATURE_LOCATION_MAX_AGE_MS,
} from './finish-contract';

const locationState = vi.hoisted(() => ({
  granted: false,
  position: null as { coords: { latitude: number; longitude: number } } | null,
  /** Non-null makes BOTH expo-location calls reject, as iOS really can. */
  throws: null as string | null,
  /** What the caller asked for — the maxAge bound is a real argument. */
  lastOptions: null as { maxAge?: number } | null,
}));

const nativeState = vi.hoisted(() => ({
  values: {} as Record<string, string>,
  fileSeq: 0,
}));
const runtimeModes = vi.hoisted(() => ({
  cameraPreview: false,
  demoMode: false,
  phase5Qa: false,
}));

vi.mock('expo-location', () => ({
  getForegroundPermissionsAsync: vi.fn(async () => {
    if (locationState.throws) throw new Error(locationState.throws);
    return { granted: locationState.granted };
  }),
  getLastKnownPositionAsync: vi.fn(async (options?: { maxAge?: number }) => {
    locationState.lastOptions = options ?? null;
    if (locationState.throws) throw new Error(locationState.throws);
    return locationState.position;
  }),
}));

/**
 * The rest of the native edge, carried over from `finish-contract.test.ts`
 * along with the subject.
 *
 * Not optional decoration: importing `./finish-contract` pulls the real
 * repository, and with it `expo-sqlite/kv-store` and `expo-file-system`, whose
 * shipped sources are untranspiled Flow. Without these three mocks vitest never
 * PARSES this file — it reports `Expected 'from', got 'typeOf'` and collects
 * zero tests, so every assertion below silently stops running while the file
 * still sits in the tree looking like coverage.
 */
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
vi.mock('@/lib/runtime-modes', () => ({ mobileRuntimeModes: runtimeModes }));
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
    delete() {}
  }
  class File {
    uri: string;
    exists = true;
    size = 2048;
    md5: string;
    constructor(...parts: (string | { uri: string })[]) {
      const [base, ...children] = parts.map((part) =>
        typeof part === 'string' ? part : part.uri
      );
      this.uri = children.length
        ? `${base?.replace(/\/$/, '')}/${children.join('/')}`
        : (base ?? '');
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

beforeEach(() => {
  locationState.granted = false;
  locationState.position = null;
  locationState.throws = null;
  locationState.lastOptions = null;
});

describe('signatureLocation', () => {
  it('returns null rather than prompting when permission was never granted', async () => {
    locationState.granted = false;
    locationState.position = { coords: { latitude: 1, longitude: 2 } };

    expect(await signatureLocation()).toBeNull();
  });

  it('returns null when permission is granted but the OS holds no fix', async () => {
    locationState.granted = true;
    locationState.position = null;

    expect(await signatureLocation()).toBeNull();
  });

  it('returns null instead of throwing when the provider errors', async () => {
    locationState.throws = 'Location services are disabled.';

    // Not merely "does not throw": the value has to be the same null the denied
    // path yields, because that is what `saveSession` is about to store.
    await expect(signatureLocation()).resolves.toBeNull();
  });

  it('BOUNDS how stale a fix may be', async () => {
    locationState.granted = true;
    locationState.position = {
      coords: { latitude: 1, longitude: 2 },
    } as never;

    await signatureLocation();

    // A cached fix from another city hours old would otherwise print on a bill
    // of lading as "where this was signed". Past the bound the OS returns null
    // and we record nothing, which proves nothing rather than proving a lie.
    expect(locationState.lastOptions).toMatchObject({
      maxAge: SIGNATURE_LOCATION_MAX_AGE_MS,
    });
  });

  it('carries the fix time and accuracy alongside the coordinate', async () => {
    locationState.granted = true;
    locationState.position = {
      coords: { latitude: 41.9, longitude: -87.6, accuracy: 12.4 },
      timestamp: Date.parse('2026-08-15T14:03:00.000Z'),
    } as never;

    // Provenance travels WITH the coordinate or the document cannot show it.
    expect(await signatureLocation()).toEqual({
      lat: 41.9,
      lng: -87.6,
      capturedAt: '2026-08-15T14:03:00.000Z',
      accuracyMeters: 12.4,
    });
  });

  it('records a null provenance rather than inventing one', async () => {
    locationState.granted = true;
    locationState.position = {
      coords: { latitude: 1, longitude: 2 },
    } as never;

    // A device that reports no timestamp or accuracy must not be given a
    // manufactured one — that is the confidence this whole change removes.
    expect(await signatureLocation()).toMatchObject({
      capturedAt: null,
      accuracyMeters: null,
    });
  });

  it('reads the last known fix into the stored shape', async () => {
    locationState.granted = true;
    locationState.position = { coords: { latitude: -33.9, longitude: 151.2 } };

    expect(await signatureLocation()).toMatchObject({ lat: -33.9, lng: 151.2 });
  });
});
