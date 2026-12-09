import { describe, expect, it } from 'vitest';
import { ApiRequestError } from '@/lib/api-error';
import {
  CLIENT_ERROR_CEILING,
  NEEDS_ATTENTION_REFUSAL_CEILING,
  classifySyncFailure,
  pendingLocalStateError,
} from './sync-contract';
import { TRANSPORT_FAILURE_SHAPES } from '@/offline/transport-failures';

/**
 * WHEN A REFUSAL STOPS BEING WORTH RETRYING.
 *
 * Split out of `sync-contract.test.ts`, which owns eligibility and ordering and
 * was already at the file-length ceiling. Everything here is about the two
 * budgets `classifySyncFailure` spends: the refusal ceiling a named, clearing
 * refusal rides, and the client-fault ceiling that ends a failure the server
 * never even saw.
 */

/**
 * `trip_owned` — SUPERSEDED, not refused (F2).
 *
 * The server answers 409 `trip_owned` to a direct workflow command on a load a
 * released Trip owns, and package 3 widened that refusal to trips in `Ready`.
 * A command a driver queued offline can therefore meet it purely because
 * dispatch staged the load, with nothing wrong on the phone. `blocked` is
 * refused by the claim path for the life of the install, which is the C-72
 * dead end; this reason clears instead.
 */
describe('a load that moved into a trip', () => {
  const now = new Date('2026-09-08T12:00:00.000Z');
  const refusal = () =>
    new ApiRequestError(409, 'This load is being executed as part of Trip 41.', {
      reason: 'trip_owned',
      tripId: 'trip-41',
      tripNumber: 41,
    });

  it('clears rather than blocking', () => {
    const decision = classifySyncFailure(refusal(), 1, now, 0);
    expect(decision.status).toBe('needs_attention');
    expect(decision.reason).toBe('trip_owned');
    // A refusal with no backoff is `blocked` wearing a different word, and the
    // retry timer that wakes the app reads exactly this field.
    expect(decision.nextAttemptAt).not.toBeNull();
    expect(decision.stopRun).toBe(false);
  });

  it('still ends at the refusal ceiling if the trip keeps the load', () => {
    const decision = classifySyncFailure(
      refusal(),
      1,
      now,
      NEEDS_ATTENTION_REFUSAL_CEILING
    );
    expect(decision.status).toBe('blocked');
  });
});

/**
 * THE CLIENT-FAULT CEILING (C-74, D-2026-0908-34).
 *
 * The failure that motivated it threw while the request was being BUILT —
 * Expo's winter `fetch` refusing a multipart part shape — so it carried no HTTP
 * status and was not a transport failure, and this function's tail called it
 * `network_unreachable`. The driver was online; the outbox told them to wait
 * for a connection; the inspection never left the phone.
 */
describe('a failure that is neither the server nor the network', () => {
  const now = new Date('2026-09-08T12:00:00.000Z');
  const clientFault = () => new Error('Unsupported FormDataPart implementation');

  it('still retries below the ceiling', () => {
    for (let attempts = 1; attempts < CLIENT_ERROR_CEILING; attempts += 1) {
      const decision = classifySyncFailure(
        clientFault(),
        attempts,
        now,
        0,
        CLIENT_ERROR_CEILING
      );
      expect(decision.status).toBe('retryable');
      expect(decision.errorCode).toBe('network_unreachable');
    }
  });

  it('retires it as a client fault on the third attempt', () => {
    const decision = classifySyncFailure(
      clientFault(),
      CLIENT_ERROR_CEILING,
      now,
      0,
      CLIENT_ERROR_CEILING
    );
    expect(decision.status).toBe('blocked');
    expect(decision.errorCode).toBe('client_error');
    expect(decision.reason).toBe('client_error');
    // No backoff on a terminal row, and one command's fault must not stop the
    // rest of the drain.
    expect(decision.nextAttemptAt).toBeNull();
    expect(decision.stopRun).toBe(false);
  });

  it('never retires a transport failure, whatever the attempt count', () => {
    for (const shape of TRANSPORT_FAILURE_SHAPES) {
      const decision = classifySyncFailure(
        shape.create(),
        CLIENT_ERROR_CEILING * 10,
        now,
        0,
        CLIENT_ERROR_CEILING
      );
      expect(`${shape.name}: ${decision.status}`).toBe(`${shape.name}: retryable`);
      expect(decision.errorCode).toBe('network_unreachable');
    }
  });

  it('never retires a wait on local state', () => {
    const decision = classifySyncFailure(
      pendingLocalStateError('The inspection checklist is not cached on this device yet.'),
      CLIENT_ERROR_CEILING * 10,
      now,
      0,
      CLIENT_ERROR_CEILING
    );
    expect(decision.status).toBe('retryable');
    expect(decision.errorCode).toBe('network_unreachable');
  });

  it('leaves an HTTP failure on the HTTP path', () => {
    const decision = classifySyncFailure(
      new ApiRequestError(500, 'server error'),
      CLIENT_ERROR_CEILING * 10,
      now,
      0,
      CLIENT_ERROR_CEILING
    );
    expect(decision.status).toBe('retryable');
    expect(decision.errorCode).toBe('http_500');
  });

  it('keeps the historic unbounded behaviour when no ceiling is passed', () => {
    // The inspection queue's contract: `sign-inspection` throws a plain Error
    // for a condition the driver can still satisfy, and `blocked` is refused by
    // `claimCommand` for the life of the install. Opting it in would cost a
    // signature, so the default must stay retryable.
    const decision = classifySyncFailure(clientFault(), 99, now);
    expect(decision.status).toBe('retryable');
    expect(decision.errorCode).toBe('network_unreachable');
  });
});
