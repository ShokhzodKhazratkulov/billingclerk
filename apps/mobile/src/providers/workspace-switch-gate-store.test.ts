import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  inspection: vi.fn(),
  driver: vi.fn(),
  trip: vi.fn(),
  pti: vi.fn(),
  operations: vi.fn(),
  external: vi.fn(),
}));

vi.mock('@/external-inspection/external-inspection-outbox', () => ({ externalInspectionPendingCount: mocks.external, subscribeExternalInspectionOutbox: vi.fn() }));
vi.mock('@/inspection/store', () => ({ readStore: mocks.inspection }));
vi.mock('@/offline/driver-outbox-store', () => ({ readDriverOutbox: mocks.driver }));
vi.mock('@/offline/operations-outbox', () => ({ operationsOutboxSummary: mocks.operations }));
vi.mock('@/offline/trip-outbox-store', () => ({ readTripOutbox: mocks.trip }));
vi.mock('@/pti/pti-store', () => ({
  readStore: mocks.pti,
  // The real predicate, not a stub: what counts as unsent PTI work is the
  // decision this gate is made of, and a double here would let the two drift.
  isUnsentPtiCommand: (status: string) => status !== 'done' && status !== 'cancelled',
}));

// Vitest hoists the store mocks above this static import.
// eslint-disable-next-line import/first
import {
  assertSignOutSafe,
  assertWorkspaceSwitchSafe,
  readWorkspaceSwitchBacklog,
} from './workspace-switch-gate';

const scope = { userId: 'user-1', orgId: 'org-1' };

// The draft the walk mints the moment it opens: nothing in it yet.
const EMPTY_UNSIGNED_DRAFT = {
  completedAt: null,
  retiredAt: null,
  photos: [],
  answers: {},
  signatureUri: null,
  priorReview: null,
  odometer: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.inspection.mockResolvedValue({ sessions: {}, commands: {} });
  mocks.driver.mockResolvedValue({ intents: {} });
  mocks.trip.mockResolvedValue({ intents: {} });
  mocks.pti.mockResolvedValue({ drafts: {}, commands: {} });
  mocks.operations.mockResolvedValue({ pending: 0, blocked: 0 });
  mocks.external.mockResolvedValue(0);
});

describe('durable workspace switch boundary', () => {
  it('blocks drafts, live commands, and messages from every durable writer', async () => {
    mocks.inspection.mockResolvedValue({
      sessions: { s1: { completedAt: null } },
      commands: { c1: { status: 'queued', supersededAt: null } },
    });
    mocks.driver.mockResolvedValue({
      intents: { d1: { status: 'retryable', supersededAt: null } },
    });
    mocks.trip.mockResolvedValue({
      intents: { t1: { status: 'queued', supersededAt: null } },
    });
    mocks.pti.mockResolvedValue({
      // An unsigned draft counts only because the driver put an answer in it.
      drafts: { p1: { ...EMPTY_UNSIGNED_DRAFT, answers: { 'cab::horn': { result: 'Pass' } } } },
      commands: {},
    });
    mocks.operations.mockResolvedValue({ pending: 0, blocked: 1 });

    await expect(readWorkspaceSwitchBacklog(scope)).resolves.toEqual({
      inspections: 2,
      driverCommands: 1,
      tripCommands: 1,
      ptiItems: 1,
      operationsMessages: 1,
      externalInspections: 0,
    });
    await expect(assertWorkspaceSwitchSafe(scope)).rejects.toThrow(
      '6 saved items'
    );
  });

  it('an EMPTY unsigned PTI draft is not unsent work (D-2026-0910-4)', async () => {
    // Measured 2026-09-10: this placeholder alone put "Finish syncing before
    // switching." on the More screen and made sign-out refuse with "Sync or
    // resolve 1 saved item" after every queue had drained.
    mocks.pti.mockResolvedValue({
      drafts: { p1: EMPTY_UNSIGNED_DRAFT },
      commands: {},
    });
    await expect(readWorkspaceSwitchBacklog(scope)).resolves.toMatchObject({ ptiItems: 0 });
    await expect(assertSignOutSafe(scope)).resolves.toBeUndefined();

    // Any of the five kinds of work brings it back.
    for (const work of [
      { answers: { 'cab::horn': { result: 'Fail' } } },
      { photos: [{ id: 'p1', status: 'queued' }] },
      { signatureUri: 'file:///documents/pti-evidence/PreTrip/signature-1.png' },
      { priorReview: { inspectionId: 'prior-1', dispositions: [] } },
      { odometer: 123457 },
    ]) {
      mocks.pti.mockResolvedValue({
        drafts: { p1: { ...EMPTY_UNSIGNED_DRAFT, ...work } },
        commands: {},
      });
      await expect(readWorkspaceSwitchBacklog(scope)).resolves.toMatchObject({ ptiItems: 1 });
    }

    // A SIGNED draft still counts while a photo is unsent, empty answers or not.
    mocks.pti.mockResolvedValue({
      drafts: {
        p1: {
          ...EMPTY_UNSIGNED_DRAFT,
          completedAt: '2026-09-10T11:00:00.000Z',
          photos: [{ id: 'p1', status: 'queued' }],
        },
      },
      commands: {},
    });
    await expect(readWorkspaceSwitchBacklog(scope)).resolves.toMatchObject({ ptiItems: 1 });
  });

  it('allows a change only after every store proves empty', async () => {
    await expect(assertWorkspaceSwitchSafe(scope)).resolves.toBeUndefined();
    expect(mocks.trip).toHaveBeenCalledWith(scope);
    expect(mocks.operations).toHaveBeenCalledWith(scope);
  });
});

describe('the durable boundary sign-out has to clear too', () => {
  it('sign-out is gated by the same backlog as a workspace switch', () => {
    // THE DEFECT. Sign-out is the ungated twin of the workspace switch: both
    // hand this device's durable stores to a different actor, and only the
    // switch was ever checked. A driver who signed out with a queued COD
    // attestation left it for whoever signed in next.
    mocks.driver.mockResolvedValue({
      intents: { d1: { status: 'queued', supersededAt: null } },
    });

    return Promise.all([
      expect(assertSignOutSafe(scope)).rejects.toThrow(
        'Sync or resolve 1 saved item before signing out.'
      ),
      expect(assertWorkspaceSwitchSafe(scope)).rejects.toThrow(
        'Sync or resolve 1 saved item before switching workspaces.'
      ),
    ]);
  });

  it('reads EVERY durable writer before letting the actor go', async () => {
    await expect(assertSignOutSafe(scope)).resolves.toBeUndefined();
    expect(mocks.inspection).toHaveBeenCalled();
    expect(mocks.driver).toHaveBeenCalled();
    expect(mocks.pti).toHaveBeenCalled();
    expect(mocks.trip).toHaveBeenCalledWith(scope);
    expect(mocks.operations).toHaveBeenCalledWith(scope);
  });
});
