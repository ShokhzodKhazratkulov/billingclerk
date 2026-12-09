import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { canRunRecoveries, recoveryScopeKey } from './sync-recovery-gate';

/**
 * The cold-start race, as a rule (walk 2026-09-09): every one-shot recovery
 * mutates a per-actor durable store, `requireActorScope` throws when no actor is
 * bound, and the provider awaits the recoveries BEFORE its per-queue error
 * boundaries — so one unbound cold start produced an unhandled rejection, a dev
 * red box over the walk's primary button (two taps swallowed), and a sync pass
 * in which nothing drained at all.
 */

const HERE = path.dirname(new URL(import.meta.url).pathname);

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

function read(relative: string): string {
  return stripComments(readFileSync(path.join(HERE, relative), 'utf8'));
}

describe('the recovery pass is a no-op until an actor is bound', () => {
  it('refuses a null scope', () => {
    expect(canRunRecoveries(null)).toBe(false);
    expect(canRunRecoveries(undefined)).toBe(false);
  });

  it('refuses a HALF scope — that is a device-global document wearing a scope', () => {
    expect(canRunRecoveries({ userId: '', orgId: 'org-1' })).toBe(false);
    expect(canRunRecoveries({ userId: 'user-1', orgId: '' })).toBe(false);
  });

  it('runs once a real actor binds', () => {
    expect(canRunRecoveries({ userId: 'user-1', orgId: 'org-1' })).toBe(true);
  });
});

describe('the pass re-fires when the scope binds, and only then', () => {
  it('has no key while there is nobody to attribute writes to', () => {
    expect(recoveryScopeKey(null)).toBeNull();
    expect(recoveryScopeKey({ userId: 'user-1', orgId: '' })).toBeNull();
  });

  it('changes null → key exactly once when the actor arrives', () => {
    const before = recoveryScopeKey(null);
    const after = recoveryScopeKey({ userId: 'user-1', orgId: 'org-1' });
    expect(before).toBeNull();
    expect(after).toBe('org-1:user-1');
    expect(after).not.toBe(before);
  });

  it('is stable for the same actor, so a re-render cannot restart the pass', () => {
    expect(recoveryScopeKey({ userId: 'user-1', orgId: 'org-1' })).toBe(
      recoveryScopeKey({ userId: 'user-1', orgId: 'org-1' })
    );
  });

  it('changes when a DIFFERENT driver signs in on the same phone', () => {
    expect(recoveryScopeKey({ userId: 'user-1', orgId: 'org-1' })).not.toBe(
      recoveryScopeKey({ userId: 'user-2', orgId: 'org-1' })
    );
    expect(recoveryScopeKey({ userId: 'user-1', orgId: 'org-1' })).not.toBe(
      recoveryScopeKey({ userId: 'user-1', orgId: 'org-2' })
    );
  });
});

/**
 * `sync-recoveries.ts` reaches `expo-image-manipulator` through the 413 heal
 * and cannot be imported by this suite at all (its own preamble says so), and
 * `offline-sync-provider.tsx` is a `.tsx` the `environment: 'node'` suite never
 * collects. So the WIRING is asserted as source — the same idiom
 * `layout-routes.guard.test.ts` uses. Comments are stripped first: the fix's
 * own explanation must not be able to satisfy the assertions.
 */
describe('the rule is actually wired into the two call sites', () => {
  const RECOVERIES = read('sync-recoveries.ts');
  const PROVIDER = read('offline-sync-provider.tsx');

  it('sync-recoveries returns before touching any store when the scope is absent', () => {
    expect(RECOVERIES).toMatch(/if \(!canRunRecoveries\(scope\)\) return;/);
    // BEFORE the recovery this gate exists for. `resumeRefusedWorkflowCommands`
    // is the one that was never scope-gated at all — the auth sweep above it
    // already checked `scope !== null` — so it is the honest anchor. Matched on
    // the CALL, not the import, or the assertion would pass on import order.
    expect(RECOVERIES.indexOf('if (!canRunRecoveries(scope)) return;')).toBeLessThan(
      RECOVERIES.indexOf('await resumeRefusedWorkflowCommands()')
    );
  });

  it('never swallows the refusal instead — a caught throw would skip the sweeps silently', () => {
    expect(RECOVERIES).not.toMatch(/try \{[\s\S]{0,200}resumeRefusedWorkflowCommands/);
  });

  it('the provider re-fires its mount pass on the scope key', () => {
    expect(PROVIDER).toMatch(/const scopeKey = recoveryScopeKey\(tripOutboxScope\);/);
    expect(PROVIDER).toMatch(
      /\}, \[error, isReady, needsAuth, scopeKey\]\);/
    );
  });
});
