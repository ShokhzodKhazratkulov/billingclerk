import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api-error';
import { classifySyncFailure } from './sync-contract';
import { deleteDamage } from './transport';

vi.mock('@/lib/auth-client', () => ({
  apiOrigin: 'https://example.test',
  authClient: { getCookie: () => '' },
}));

// `transport.ts` now reaches `liveConditionMarks` for the send-time condition
// check, and that function lives beside the durable store. Nothing in this file
// touches the store, but the module graph loads it — and without these mocks
// the suite fails to PARSE React Native's Flow and collects zero tests (C-35).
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

function respondWith(status: number, body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status }))
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('deleteDamage — which failures are terminal', () => {
  it('treats an already-gone row as success', async () => {
    // One dropped ACK on a rural connection must not become a permanent block.
    // The row is gone, which is exactly what the caller asked for.
    respondWith(404, { error: 'Damage entry not found', code: 'damage_not_found' });
    await expect(deleteDamage('token-1', 'damage_server_1')).resolves.toBeUndefined();
  });

  it('throws a RETRYABLE error for the unlink/delete race', async () => {
    // The server calls this conflict retryable, but the client classifies every
    // unhandled 4xx as `blocked`, which is terminal for the life of the install
    // — the removed mark would stay on the signed document forever. The `code`
    // is what keeps the two apart.
    respondWith(409, { error: 'linked while it was being removed', code: 'link_race' });
    const error = await deleteDamage('token-1', 'damage_server_1').catch(
      (cause: unknown) => cause
    );
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ApiRequestError);
    expect(classifySyncFailure(error, 1).status).toBe('retryable');
  });

  it('still surfaces a dead link so the token refresh can fire', async () => {
    // A 404 WITHOUT the code is an expired link, not a missing row.
    respondWith(404, { error: 'Invalid or expired link' });
    const error = await deleteDamage('token-1', 'damage_server_1').catch(
      (cause: unknown) => cause
    );
    expect(error).toBeInstanceOf(ApiRequestError);
    expect((error as ApiRequestError).status).toBe(404);
  });

  it('leaves a genuine conflict terminal', async () => {
    // A 409 with no code — "this phase has already been signed" — is not
    // retryable and must not be laundered into one.
    respondWith(409, { error: 'This phase has already been signed.' });
    const error = await deleteDamage('token-1', 'damage_server_1').catch(
      (cause: unknown) => cause
    );
    expect(error).toBeInstanceOf(ApiRequestError);
    expect(classifySyncFailure(error, 1).status).toBe('blocked');
  });
});
