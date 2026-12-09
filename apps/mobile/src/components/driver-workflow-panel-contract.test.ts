/**
 * WHAT THE LOAD PANEL PROMISES ABOUT A COMMAND THAT CAN NEVER BE SENT.
 *
 * The panel consulted the refusal copy only when `needsAttention > 0`, so a
 * BLOCKED row printed "1 sync command cannot be sent" over "1 pending command ·
 * retained through relaunch" beside a live Sync button, while the Today card
 * one screen back already named the reason (D-2026-0909-8). Two of those three
 * are promises the queue cannot keep: a blocked command is never claimed again,
 * so nothing about it is retained pending anything and Sync cannot move it.
 *
 * These branches lived in JSX until this wave, which in `apps/mobile` means no
 * test could reach them: vitest runs in a node environment and collects
 * `*.test.ts` only.
 */
import { describe, expect, it } from 'vitest';
import {
  panelSyncBanner,
  type PanelSyncCounts,
} from './driver-workflow-panel-contract';

function counts(overrides: Partial<PanelSyncCounts> = {}): PanelSyncCounts {
  return {
    pending: 0,
    blocked: 0,
    syncing: 0,
    needsAttention: 0,
    reason: null,
    reasonDetail: null,
    reasonError: null,
    reasonStatus: null,
    ...overrides,
  };
}

describe('a blocked row', () => {
  const blockedAlone = counts({
    pending: 1,
    blocked: 1,
    reason: 'assignment_changed',
    reasonError: 'This load’s driver assignment changed. Refresh before continuing.',
    reasonStatus: 'blocked',
  });

  it('says WHY, in the words the rest of the app uses', () => {
    expect(panelSyncBanner(blockedAlone, 'iPhone')?.headline).toBe(
      'This load’s driver assignment changed. Refresh before continuing.'
    );
  });

  it('never promises the queue will carry it through a relaunch', () => {
    const banner = panelSyncBanner(blockedAlone, 'iPhone');
    expect(banner?.detail).not.toMatch(/retained through relaunch/);
    expect(banner?.detail).toBe('1 command cannot be sent and will not retry. Call dispatch.');
  });

  it('withholds Sync when nothing in the queue can move', () => {
    // The control ran real code and could change nothing: `claimIntent`
    // refuses a blocked row for the life of the install (C-72).
    expect(panelSyncBanner(blockedAlone, 'iPhone')?.showSync).toBe(false);
  });

  it('keeps Sync when something else on the load still can move', () => {
    const banner = panelSyncBanner(
      counts({
        pending: 3,
        blocked: 1,
        reason: 'assignment_changed',
        reasonError: 'This load\u2019s driver assignment changed. Refresh before continuing.',
        reasonStatus: 'blocked',
      }),
      'iPhone'
    );
    expect(banner?.showSync).toBe(true);
    expect(banner?.detail).toBe(
      '1 command cannot be sent and will not retry · 2 commands still waiting to send'
    );
  });

  it('counts them when the refusal has no name this build can read', () => {
    const banner = panelSyncBanner(counts({ pending: 2, blocked: 2 }), 'iPhone');
    expect(banner?.headline).toBe('2 commands cannot be sent and will not retry');
    expect(banner?.showSync).toBe(false);
  });

  it('refuses a reason that belongs to the retrying row, not the blocked one', () => {
    // One summary, one reason, two refusals on the load. Printing the COD
    // sentence over a blocked count describes a refusal that is not the one
    // being reported.
    const banner = panelSyncBanner(
      counts({
        pending: 2,
        blocked: 1,
        needsAttention: 1,
        reason: 'cod_unresolved',
        reasonStatus: 'needs_attention',
      }),
      'iPhone'
    );
    expect(banner?.headline).toBe('1 command cannot be sent and will not retry');
  });
});

describe('a row that is refused but still retrying', () => {
  it('names the reason and the move the driver has to make', () => {
    const banner = panelSyncBanner(
      counts({
        pending: 1,
        needsAttention: 1,
        reason: 'insufficient_evidence',
        reasonStatus: 'needs_attention',
      }),
      'iPhone'
    );
    expect(banner?.headline).toBe('A vehicle on this load is missing a required photo');
    expect(banner?.detail).toBe('Finish the vehicle below, then tap Sync');
    expect(banner?.showSync).toBe(true);
  });

  it('says who is actually waiting when the driver cannot clear it', () => {
    expect(
      panelSyncBanner(
        counts({
          pending: 1,
          needsAttention: 1,
          reason: 'all_vehicles_waived',
          reasonStatus: 'needs_attention',
        }),
        'iPhone'
      )?.detail
    ).toBe('Waiting on dispatch · retrying on its own');
  });
});

describe('a queue with nothing wrong with it', () => {
  it('reports a send in flight', () => {
    const banner = panelSyncBanner(counts({ pending: 2, syncing: 1 }), 'iPhone');
    expect(banner?.headline).toBe('Syncing saved work');
    expect(banner?.alarming).toBe(false);
  });

  it('keeps the custody claim for work that really is retained', () => {
    const banner = panelSyncBanner(counts({ pending: 1 }), 'iPhone');
    expect(banner?.headline).toBe('Saved safely on this iPhone');
    expect(banner?.detail).toBe('1 pending command · retained through relaunch');
    expect(banner?.showSync).toBe(true);
  });

  it('draws no banner at all when the load has nothing queued', () => {
    expect(panelSyncBanner(counts(), 'iPhone')).toBeNull();
    expect(panelSyncBanner(undefined, 'iPhone')).toBeNull();
  });
});
