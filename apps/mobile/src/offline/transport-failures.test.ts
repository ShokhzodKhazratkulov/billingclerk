import { describe, expect, it } from 'vitest';
import { ApiRequestError } from '@/lib/api-error';
import { classifySyncFailure } from '@/inspection/sync-contract';
import {
  isTransportFailure,
  TRANSPORT_FAILURE_SHAPES,
  expoFetchError,
} from './transport-failures';

/**
 * The guard against the defect class that let the offline feature ship dead:
 * a predicate written and tested against ONE runtime's error shape, while the
 * device produced another.
 *
 * Every predicate that answers "is the server unreachable?" is exercised here
 * against EVERY known shape. A new offline guard that handles only TypeError
 * will fail these tests instead of silently failing in a truck.
 */
describe('every offline decision handles every runtime error shape', () => {
  for (const shape of TRANSPORT_FAILURE_SHAPES) {
    it(`isTransportFailure accepts: ${shape.name}`, () => {
      expect(isTransportFailure(shape.create())).toBe(true);
    });

    it(`classifySyncFailure retries: ${shape.name}`, () => {
      // A transport failure must never be classified as permanently blocked —
      // that would strand a driver's inspection evidence on the device.
      const decision = classifySyncFailure(shape.create(), 1);
      expect(decision.status).toBe('retryable');
      expect(decision.errorCode).toBe('network_unreachable');
    });
  }

  it('the Expo shape is NOT a TypeError — the assumption that broke on device', () => {
    const thrown = expoFetchError();
    expect(thrown).not.toBeInstanceOf(TypeError);
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown.name).toBe('FetchError');
    expect(thrown.message).toMatch(/^fetch failed/);
  });
});

describe('authorization failures are never treated as transport failures', () => {
  // The inverse guard: widening transport detection must not swallow a real
  // server refusal, which would serve cached data to a de-authorized user.
  for (const status of [400, 401, 403, 404, 409, 422, 500]) {
    it(`HTTP ${status} is not a transport failure`, () => {
      expect(isTransportFailure(new ApiRequestError(status, 'refused'))).toBe(false);
    });
  }

  it('401 blocks the inspection sync rather than retrying forever', () => {
    const decision = classifySyncFailure(new ApiRequestError(401, 'Unauthorized'), 1);
    expect(decision.status).toBe('blocked');
    expect(decision.errorCode).toBe('authentication_required');
  });
});
