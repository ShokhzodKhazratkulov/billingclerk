import { describe, expect, it } from 'vitest';

/**
 * What the signature declares it removed (defect F6, class C-42).
 *
 * No mocks: the module under test imports a TYPE and nothing else, which is
 * the point of splitting it out. The decision is reachable without the durable
 * store, a fake `fetch`, or a running sync pass.
 */
import { declaredRemovedConditionMarkIds } from './sign-declaration';
import type { QueuedDamage } from './store-types';

function mark(overrides: Partial<QueuedDamage> = {}): QueuedDamage {
  return {
    id: 'mark-1',
    code: 'S',
    area: 'left front door',
    note: null,
    view: 'left',
    x: 0.4,
    y: 0.5,
    anchorEvidenceId: null,
    removedAt: null,
    status: 'queued',
    attempts: 0,
    remoteId: null,
    error: null,
    ...overrides,
  };
}

const REMOVED_AT = '2026-08-16T09:00:00.000Z';

describe('declaredRemovedConditionMarkIds', () => {
  it('names a tombstoned mark by its SERVER id', () => {
    // The F6 mark: uploaded, then removed by the driver before signing, with
    // its `delete-damage` still queued behind a backoff. Naming it here is what
    // gets it off the signed document.
    expect(
      declaredRemovedConditionMarkIds({
        damages: [mark({ removedAt: REMOVED_AT, remoteId: 'damage_server_1' })],
      })
    ).toEqual(['damage_server_1']);
  });

  it('NEVER names a live mark', () => {
    // The declaration is a list of removals, not a picture of the screen. The
    // web capture page writes marks to the SAME inspection and phase and this
    // device never hydrates `damages` from the server, so a "delete everything
    // I cannot see" instruction would destroy a consignee's delivery exception
    // the moment the driver signed from the app.
    expect(
      declaredRemovedConditionMarkIds({
        damages: [
          mark({ id: 'live', remoteId: 'damage_server_live' }),
          mark({ id: 'gone', removedAt: REMOVED_AT, remoteId: 'damage_server_gone' }),
        ],
      })
    ).toEqual(['damage_server_gone']);
  });

  it('skips a tombstone that never reached the server', () => {
    // Unreachable at signing time — the sign barrier holds until every
    // `upload-damage` reaches `done` — and the skip fails safe anyway: a mark
    // the server never received cannot be named, and naming nothing removes
    // nothing. A LOCAL id must never travel on this wire.
    expect(
      declaredRemovedConditionMarkIds({
        damages: [mark({ id: 'local-only', removedAt: REMOVED_AT, remoteId: null })],
      })
    ).toEqual([]);
  });

  it('declares nothing at all when the driver removed nothing', () => {
    expect(
      declaredRemovedConditionMarkIds({
        damages: [mark({ remoteId: 'damage_server_1' })],
      })
    ).toEqual([]);
  });

  it('de-duplicates a server id claimed by two tombstones', () => {
    // A corrupted or hand-edited store is the only route here, and
    // `readStoreUnsafe` parses the durable document through `unknown`, so tsc
    // cannot rule it out. Sending one id twice would be a wire lie.
    expect(
      declaredRemovedConditionMarkIds({
        damages: [
          mark({ id: 'a', removedAt: REMOVED_AT, remoteId: 'damage_server_1' }),
          mark({ id: 'b', removedAt: REMOVED_AT, remoteId: 'damage_server_1' }),
        ],
      })
    ).toEqual(['damage_server_1']);
  });

  it('names the RETIRED half of an edited mark, and not its replacement', () => {
    // `replaceConditionMark`'s sent-branch shape. The replacement upload IS
    // barriered ahead of the signature, the retiring delete is NOT, so without
    // this declaration the signed document printed BOTH the wrong mark and the
    // corrected one.
    expect(
      declaredRemovedConditionMarkIds({
        damages: [
          mark({ id: 'old', removedAt: REMOVED_AT, remoteId: 'damage_server_old' }),
          mark({ id: 'new', remoteId: 'damage_server_new' }),
        ],
      })
    ).toEqual(['damage_server_old']);
  });
});
