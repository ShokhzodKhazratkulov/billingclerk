import { beforeEach, describe, expect, it } from 'vitest';
import {
  actorScopedKey,
  adoptUnscopedDocument,
  bindActorScope,
  currentActorScope,
  requireActorScope,
  sameActor,
} from './actor-scope';

function fakeStorage(seed: Record<string, string> = {}) {
  const values = new Map(Object.entries(seed));
  return {
    values,
    getItem: async (key: string) => values.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: async (key: string) => {
      values.delete(key);
    },
  };
}

beforeEach(() => {
  bindActorScope(null);
});

describe('binding the actor a durable store belongs to', () => {
  it('refuses to name a key with nobody signed in', () => {
    expect(() => requireActorScope('Saved driver commands')).toThrow(
      'Saved driver commands cannot be opened without an authenticated organization scope.'
    );
  });

  it('treats a half-formed profile as nobody', () => {
    // `fallbackProfile()` renders with `organizationId: ''` before the bootstrap
    // lands. Binding that would give every signed-out render one shared
    // document — the device-global store again, wearing a scope.
    bindActorScope({ userId: 'driver-1', orgId: '' });
    expect(currentActorScope()).toBeNull();
    bindActorScope({ userId: '', orgId: 'org-1' });
    expect(currentActorScope()).toBeNull();
  });

  it('copies the scope so a later mutation cannot re-point a bound store', () => {
    const live = { userId: 'driver-1', orgId: 'org-1' };
    bindActorScope(live);
    live.userId = 'driver-2';
    expect(currentActorScope()).toEqual({ userId: 'driver-1', orgId: 'org-1' });
  });

  it('separates two drivers and two organizations in the key', () => {
    const base = 'billingclerk.driver.outbox.v1';
    const one = actorScopedKey(base, { userId: 'a', orgId: 'org-1' });
    expect(one).not.toBe(actorScopedKey(base, { userId: 'b', orgId: 'org-1' }));
    expect(one).not.toBe(actorScopedKey(base, { userId: 'a', orgId: 'org-2' }));
  });

  it('encodes an id that would otherwise forge another actor’s key', () => {
    // Without encoding, userId `a:org-2` under org `org-1` and userId `a` under
    // a crafted org would collide on one document.
    expect(actorScopedKey('k', { userId: 'a:b', orgId: 'o' })).toBe('k:o:a%3Ab');
  });

  it('sameActor is false whenever either side is unknown', () => {
    expect(sameActor(null, { userId: 'a', orgId: 'o' })).toBe(false);
    expect(sameActor({ userId: 'a', orgId: 'o' }, null)).toBe(false);
    expect(
      sameActor({ userId: 'a', orgId: 'o' }, { userId: 'a', orgId: 'o' })
    ).toBe(true);
  });
});

describe('adopting a pre-upgrade device’s unscoped document', () => {
  it('hands it to the FIRST actor and deletes the global key', async () => {
    const storage = fakeStorage({ 'store.v1': '{"queued":1}' });
    const adopted = await adoptUnscopedDocument(
      storage,
      'store.v1',
      'store.v1:org-1:driver-1'
    );
    expect(adopted).toBe('{"queued":1}');
    expect(storage.values.get('store.v1:org-1:driver-1')).toBe('{"queued":1}');
    // The delete is what makes it exactly-once. Leaving the global key would
    // let the NEXT driver inherit the same backlog — the original defect.
    expect(storage.values.has('store.v1')).toBe(false);
  });

  it('gives a SECOND actor nothing once the first has adopted', async () => {
    const storage = fakeStorage({ 'store.v1': '{"queued":1}' });
    await adoptUnscopedDocument(storage, 'store.v1', 'store.v1:org-1:driver-1');
    expect(
      await adoptUnscopedDocument(storage, 'store.v1', 'store.v1:org-1:driver-2')
    ).toBeNull();
  });

  it('never overwrites a document the actor already has', async () => {
    const storage = fakeStorage({
      'store.v1': '{"global":true}',
      'store.v1:org-1:driver-1': '{"mine":true}',
    });
    expect(
      await adoptUnscopedDocument(storage, 'store.v1', 'store.v1:org-1:driver-1')
    ).toBe('{"mine":true}');
    expect(storage.values.get('store.v1')).toBe('{"global":true}');
  });

  it('reports nothing on a fresh install and touches no key', async () => {
    const storage = fakeStorage();
    expect(
      await adoptUnscopedDocument(storage, 'store.v1', 'store.v1:org-1:driver-1')
    ).toBeNull();
    expect(storage.values.size).toBe(0);
  });
});
