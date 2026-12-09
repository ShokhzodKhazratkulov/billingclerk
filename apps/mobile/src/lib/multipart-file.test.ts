import { describe, expect, it, vi } from 'vitest';
import { convertFormDataAsync } from 'expo/src/winter/fetch/convertFormData';
import { multipartFile } from './multipart-file';

/**
 * LIBRARY PIN, not a unit test (C-74, D-2026-0908-34).
 *
 * The bug this file exists for was not in our code's logic: it was that the
 * HTTP runtime underneath us changed which multipart part shapes it accepts,
 * and nothing in the repository was watching. Expo's winter `fetch` is
 * installed over the global `fetch` on device, and IT serializes the body —
 * `convertFormDataAsync` — so the shapes that function accepts are a real
 * contract this app depends on, as load-bearing as any server schema.
 *
 * So this suite drives the ACTUAL library function, not a copy of it, over
 * both shapes: the one we now send must serialize, and the one that was dead
 * in production must still throw the exact message the device reported. An
 * Expo upgrade that changes either answer fails here — in CI, on a laptop —
 * instead of silently on a driver's phone with the outbox saying "offline".
 */

const SIGNATURE_URI = 'file:///pti/signature.png';
/** A PNG magic number plus two recognisable payload bytes. */
const SIGNATURE_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x42, 0x43,
]);

vi.mock('expo-file-system', () => ({
  File: class {
    readonly uri: string;

    constructor(uri: string) {
      this.uri = uri;
    }

    bytes(): Promise<Uint8Array> {
      if (this.uri !== SIGNATURE_URI) {
        return Promise.reject(new Error(`No such file: ${this.uri}`));
      }
      return Promise.resolve(SIGNATURE_BYTES);
    }
  },
}));

/**
 * The FormData the app actually appends to on device.
 *
 * React Native's own FormData, patched by `installFormDataPatch`
 * (`expo/src/winter/FormData.ts`): a non-Blob OBJECT is stored verbatim —
 * neither stringified nor wrapped — and `entries()` yields the stored
 * `[name, value]` pairs. Node's built-in FormData cannot stand in for it: it
 * coerces any non-Blob value with `String(value)`, so every part under test
 * would arrive as the text "[object Object]" and both cases below would pass
 * for the wrong reason.
 */
class RuntimeFormData {
  private readonly parts: [string, unknown][] = [];

  append(name: string, value: unknown): void {
    this.parts.push([String(name), typeof value === 'object' ? value : String(value)]);
  }

  *entries(): IterableIterator<[string, unknown]> {
    yield* this.parts;
  }
}

function formData(): RuntimeFormData {
  return new RuntimeFormData();
}

/** The serializer's parameter is the DOM type; the runtime hands it this. */
function serialize(form: RuntimeFormData) {
  return convertFormDataAsync(form as unknown as FormData);
}

/** Byte-for-character view of the body, so headers and raw bytes read alike. */
function latin1(body: Uint8Array): string {
  return new TextDecoder('latin1').decode(body);
}

describe('multipartFile against the runtime that serializes it', () => {
  it('serializes into the body with its filename, content type and bytes', async () => {
    const form = formData();
    form.append('clientMutationId', 'mutation-1');
    form.append(
      'signature',
      multipartFile(SIGNATURE_URI, 'signature.png', 'image/png') as unknown as Blob
    );

    const { body, boundary } = await serialize(form);
    const wire = latin1(body);

    expect(wire).toContain(`--${boundary}`);
    expect(wire).toContain('content-disposition: form-data; name="clientMutationId"');
    expect(wire).toContain('mutation-1');
    expect(wire).toContain(
      'content-disposition: form-data; name="signature"; filename="signature.png"'
    );
    expect(wire).toContain('content-type: image/png');
    expect(wire).toContain(latin1(SIGNATURE_BYTES));
  });

  it('keeps the caller’s name and type instead of deriving them from the URI', async () => {
    const form = formData();
    form.append(
      'file',
      multipartFile(SIGNATURE_URI, 'front-bumper.jpg', 'image/jpeg') as unknown as Blob
    );

    const wire = latin1((await serialize(form)).body);

    expect(wire).toContain('filename="front-bumper.jpg"');
    expect(wire).toContain('content-type: image/jpeg');
    expect(wire).not.toContain('image/png');
  });

  it('rejects the React Native `{ uri }` part that shipped dead in production', async () => {
    const form = formData();
    form.append('signature', {
      uri: SIGNATURE_URI,
      name: 'signature.png',
      type: 'image/png',
    });

    // The EXACT message the durable PTI outbox stored, eight attempts deep,
    // while telling the driver their signed inspection was waiting on a
    // connection they already had.
    await expect(serialize(form)).rejects.toThrow(
      'Unsupported FormDataPart implementation'
    );
  });
});
