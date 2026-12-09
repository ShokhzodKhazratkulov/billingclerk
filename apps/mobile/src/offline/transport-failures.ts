/**
 * The transport-failure shapes this app can actually receive at runtime.
 *
 * Exists because a `TypeError`-only guard shipped and was dead on every
 * physical device for the entire life of the offline feature: the tests threw
 * React Native's shape, the device threw Expo's, and nothing connected the two.
 * A single exported list means a new guard cannot be written against one
 * runtime and silently miss the other — `transport-failures.test.ts` asserts
 * every shape here is classified as a transport failure.
 *
 * WHICH RUNTIME IS LIVE:
 *  - **Expo's fetch** is installed over the global in
 *    `expo/src/winter/runtime.native.ts` unless `EXPO_PUBLIC_USE_RN_FETCH` is
 *    set. This app never sets it, so on device this is ALWAYS what throws.
 *  - React Native's whatwg polyfill only applies if that flag is set, or in
 *    environments where Expo's winter runtime is not installed.
 *
 * Add a shape here the moment a new one is observed in the wild. Do not add a
 * shape speculatively: each entry is a claim that a real runtime produces it.
 */

/**
 * Whether a thrown value proves the SERVER WAS UNREACHABLE, as opposed to
 * reachable-and-refusing.
 *
 * Lives HERE rather than in `snapshot.ts` so it stays a pure predicate with no
 * native imports: `snapshot.ts` pulls in `expo-sqlite`, which cannot load in a
 * plain node test environment, and a rule this load-bearing must be testable
 * without a device or a mock.
 *
 * Deliberately NOT a blanket catch: an `ApiRequestError` (a real HTTP status)
 * and a Zod schema failure must still propagate, so a 401/403 revocation or a
 * response-shape drift can never hide behind previously authorized data.
 */
export function isTransportFailure(cause: unknown): boolean {
  if (cause instanceof TypeError) return true;
  if (!(cause instanceof Error)) return false;
  // Match Expo structurally rather than by identity: importing its internal
  // error class would couple this module to an Expo private path.
  return cause.name === 'FetchError' || cause.message.startsWith('fetch failed');
}

/** Expo's `FetchError` (expo/src/winter/fetch/FetchErrors.ts): extends Error,
 *  NOT TypeError, and prefixes every message with "fetch failed: ". */
export function expoFetchError(
  detail = 'The Internet connection appears to be offline.'
): Error {
  const error = new Error(`fetch failed: ${detail}`);
  error.name = 'FetchError';
  return error;
}

/** React Native's whatwg-fetch polyfill shape. */
export function reactNativeFetchError(): Error {
  return new TypeError('Network request failed');
}

/** The bare message the owner observed on a physical iPhone in Airplane Mode,
 *  with no further detail appended. */
export function bareFetchFailedError(): Error {
  return new Error('fetch failed');
}

/**
 * Every transport-failure shape, for exhaustive testing. Any predicate that
 * decides "is the server unreachable?" must accept ALL of these.
 */
export const TRANSPORT_FAILURE_SHAPES: readonly {
  name: string;
  create: () => Error;
}[] = [
  { name: "Expo FetchError (device default)", create: () => expoFetchError() },
  { name: 'React Native TypeError', create: reactNativeFetchError },
  { name: 'bare "fetch failed"', create: bareFetchFailedError },
];
