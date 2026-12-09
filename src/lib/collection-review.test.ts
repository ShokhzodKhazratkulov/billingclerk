import { describe, it, expect, vi, beforeEach } from 'vitest';
import { reviewCollectionTx } from './collection-review';
const audit = vi.hoisted(() => vi.fn());
vi.mock('@/lib/audit-critical', () => ({ logActionCritical: audit }));
const actor = { orgId: 'org-a', userId: 'reviewer', email: 'a@example.test', role: 'accountant' };
function tx(requestId = 'report-current') {
  return { $queryRaw: vi.fn().mockResolvedValue([{ id: 'load-a' }]), codCollection: {
    findFirst: vi.fn().mockResolvedValue({ requestId, acknowledgedAt: null, reviewNote: null }),
    update: vi.fn().mockResolvedValue({}),
  } };
}
beforeEach(() => vi.clearAllMocks());
describe('office collection review', () => {
  it('locks the load, verifies the revision, and writes only evidence review + critical audit', async () => {
    const db = tx(); const now = new Date('2026-09-11T01:00:00Z');
    expect(await reviewCollectionTx(db as never, actor as never, { loadId: 'load-a', requestId: 'report-current', action: 'reviewed' }, now)).toEqual({ ok: true });
    expect(db.codCollection.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { orgId: 'org-a', loadId: 'load-a' } }));
    expect(db.codCollection.update).toHaveBeenCalledWith({ where: { orgId_loadId: { orgId: 'org-a', loadId: 'load-a' } }, data: { acknowledgedAt: now, reviewedByUserId: 'reviewer', reviewNote: null } });
    expect(db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(db.codCollection.findFirst.mock.invocationCallOrder[0]);
    expect(audit).toHaveBeenCalledWith(actor, expect.objectContaining({ action: 'collection.review' }), db);
  });
  it('rejects a stale review after the driver amends without writing', async () => {
    const db = tx('amended');
    expect(await reviewCollectionTx(db as never, actor as never, { loadId: 'load-a', requestId: 'old-report', action: 'reviewed' })).toEqual({ ok: false, reason: 'stale' });
    expect(db.codCollection.update).not.toHaveBeenCalled(); expect(audit).not.toHaveBeenCalled();
  });
  it('keeps follow-up unacknowledged and requires an explanation', async () => {
    const db = tx();
    expect(await reviewCollectionTx(db as never, actor as never, { loadId: 'load-a', requestId: 'report-current', action: 'follow_up' })).toEqual({ ok: false, reason: 'note_required' });
    await reviewCollectionTx(db as never, actor as never, { loadId: 'load-a', requestId: 'report-current', action: 'follow_up', note: 'Payer promised the remainder tomorrow' });
    expect(db.codCollection.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ acknowledgedAt: null, reviewedByUserId: 'reviewer' }) }));
  });
  it('checks money authority again inside the writer', async () => {
    const db = tx();
    expect(await reviewCollectionTx(db as never, { ...actor, role: 'driver' } as never, { loadId: 'load-a', requestId: 'report-current', action: 'reviewed' })).toEqual({ ok: false, reason: 'forbidden' });
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });
  it('does not swallow audit failure', async () => {
    audit.mockRejectedValueOnce(new Error('audit unavailable'));
    await expect(reviewCollectionTx(tx() as never, actor as never, { loadId: 'load-a', requestId: 'report-current', action: 'reviewed' })).rejects.toThrow('audit unavailable');
  });
});
