import { File } from 'expo-file-system';

/**
 * A file part the app's HTTP runtime can actually put on the wire.
 *
 * THE DEFECT THIS EXISTS FOR (C-74). Expo installs its winter `fetch` over the
 * global (`expo/src/winter/runtime.native.ts`, unless `EXPO_PUBLIC_USE_RN_FETCH`
 * is set — this app never sets it, and must not: RN's fetch ignores
 * `redirect: 'error'`, which `lib/api.ts` relies on). That runtime serializes a
 * multipart body itself, in `expo/src/winter/fetch/convertFormData.ts`, and it
 * accepts exactly three part shapes: a string, a real `Blob`, or an object with
 * a `bytes()` method. React Native's proprietary `{ uri, name, type }` file part
 * — the shape every RN upload tutorial teaches, and the shape this app used —
 * is NOT one of them: the converter's own header says "`uri` is not supported"
 * and its final branch throws `Unsupported FormDataPart implementation`.
 *
 * The throw happens while BUILDING the request, so nothing is ever sent. The
 * outbox saw a plain `Error`, classified it as unreachable-network, and told a
 * driver standing on full LTE that their signed pre-trip would "send
 * automatically when your connection returns". It never could. See
 * `sync-contract.ts`'s client-error ceiling for the other half of the fix.
 *
 * So: read the local file and hand the runtime its bytes.
 *
 * `name` and `type` are passed through EXACTLY as the caller gave them and are
 * never derived from the URI's extension. They are wire contract, not
 * decoration — `convertFormDataAsync` writes `name` into `filename="…"` and
 * `type` into the part's `Content-Type`, and the server validates both (the PTI
 * signature must arrive as `image/png`). A captured photo's cache URI routinely
 * has no extension at all.
 */
export interface MultipartFilePart {
  /** Becomes `filename="…"` on the part. */
  readonly name: string;
  /** Becomes the part's `Content-Type`. */
  readonly type: string;
  /** The one method `convertFormDataAsync` probes for (`'bytes' in entry`). */
  bytes(): Promise<Uint8Array>;
}

/**
 * Build a multipart file part for a local `file://` URI.
 *
 * The read is LAZY — deliberately. The part is appended when the request is
 * assembled but only serialized when the request is sent, and a queued upload
 * can sit in the outbox across a backgrounding. Reading at `bytes()` time means
 * the send fails on the bytes that exist then, rather than on a snapshot taken
 * earlier, and a part that is built and abandoned costs nothing.
 */
export function multipartFile(
  uri: string,
  name: string,
  type: string
): MultipartFilePart {
  return {
    name,
    type,
    bytes: () => new File(uri).bytes(),
  };
}
