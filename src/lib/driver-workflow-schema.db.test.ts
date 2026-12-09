import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { deleteLoadsWithP6Mirrors } from '../../tests/helpers/p6-cleanup';

const OWNER_URL = process.env.DATABASE_URL;
const APP_URL = process.env.RLS_APP_DATABASE_URL;
const run = `workflow-${randomUUID()}`;
const orgA = `${run}-a`, orgB = `${run}-b`;

describe.skipIf(!OWNER_URL || !APP_URL)('driver workflow retained evidence on PostgreSQL', () => {
  let ownerPool: pg.Pool, appPool: pg.Pool, owner: PrismaClient;
  beforeAll(async () => {
    if (!['127.0.0.1', 'localhost'].includes(new URL(OWNER_URL!).hostname)) {
      throw new Error('This fixture suite requires a disposable local database.');
    }
    ownerPool = new pg.Pool({ connectionString: OWNER_URL });
    appPool = new pg.Pool({ connectionString: APP_URL });
    owner = new PrismaClient({ adapter: new PrismaPg(ownerPool) });
    for (const orgId of [orgA, orgB]) {
      await owner.organization.create({ data: { id: orgId, name: run } });
      await owner.truck.create({ data: { id: `${orgId}-truck`, orgId, unitNumber: run } });
      await owner.driver.create({ data: { id: `${orgId}-driver`, orgId, name: run, truckId: `${orgId}-truck` } });
      await owner.load.create({ data: { id: `${orgId}-load`, orgId, origin: 'Fixture origin', destination: 'Fixture destination', customerName: run, driverId: `${orgId}-driver` } });
      await owner.ptiChecklistTemplate.create({ data: { id: `${orgId}-template`, orgId, name: run, equipmentType: 'CarHaulTruck', sections: [] } });
    }
  });
  afterAll(async () => {
    if (!owner) return;
    const where = { orgId: { in: [orgA, orgB] } };
    await owner.externalInspectionAttestation.deleteMany({ where });
    await owner.ptiPolicyException.deleteMany({ where });
    await owner.ptiInspection.deleteMany({ where });
    await owner.ptiChecklistTemplate.deleteMany({ where });
    for (const orgId of [orgA, orgB]) await deleteLoadsWithP6Mirrors(owner, orgId);
    await owner.driver.deleteMany({ where });
    await owner.truck.deleteMany({ where });
    await owner.organization.deleteMany({ where: { id: { in: [orgA, orgB] } } });
    await owner.$disconnect(); await ownerPool.end(); await appPool.end();
  });
  async function app<T>(orgId: string, work: (db: pg.PoolClient) => Promise<T>) {
    const db = await appPool.connect();
    try { await db.query('BEGIN'); await db.query("SELECT set_config('app.current_org',$1,true)", [orgId]); const value = await work(db); await db.query('COMMIT'); return value; }
    catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }
  function inspection(key: string) {
    return { orgId: orgA, driverId: `${orgA}-driver`, truckId: `${orgA}-truck`, templateId: `${orgA}-template`, type: 'PreTrip', shiftDate: new Date('2026-09-11T00:00:00Z'), startedAt: new Date(), completedAt: new Date(), durationSec: 0, hasDefects: false, safeToOperate: true, clientMutationId: randomUUID(), occurrenceKey: key };
  }
  it('database arbitrates concurrent fresh identities for one occurrence; archive keeps the slot and void frees it', async () => {
    const key = `${run}-occurrence`;
    const results = await Promise.allSettled([owner.ptiInspection.create({ data: inspection(key) }), owner.ptiInspection.create({ data: inspection(key) })]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    const saved = await owner.ptiInspection.findFirstOrThrow({ where: { orgId: orgA, occurrenceKey: key } });
    await owner.ptiInspection.update({ where: { id: saved.id }, data: { archivedAt: new Date(), archivedById: `${orgA}-driver` } });
    await expect(owner.ptiInspection.create({ data: inspection(key) })).rejects.toMatchObject({ code: 'P2002' });
    await owner.ptiInspection.update({ where: { id: saved.id }, data: { status: 'Voided', voidedAt: new Date(), voidReason: 'Fixture correction' } });
    await expect(owner.ptiInspection.create({ data: inspection(key) })).resolves.toMatchObject({ occurrenceKey: key });
    expect(await owner.ptiInspection.count({ where: { orgId: orgA, occurrenceKey: key } })).toBe(2);
  });
  it('legacy null occurrence keys retain distinct original reports', async () => {
    await owner.ptiInspection.create({ data: { ...inspection('unused'), occurrenceKey: null } });
    await owner.ptiInspection.create({ data: { ...inspection('unused'), occurrenceKey: null } });
    expect(await owner.ptiInspection.count({ where: { orgId: orgA, occurrenceKey: null } })).toBe(2);
  });
  it('external receipts and PTI exceptions are tenant-isolated and append-only for runtime', async () => {
    await owner.externalInspectionAttestation.create({ data: { id: `${run}-receipt`, orgId: orgA, loadId: `${orgA}-load`, driverId: `${orgA}-driver`, actorUserId: 'fixture', requestId: run, providerId: 'central_dispatch', policyVersion: 1, response: 'submitted', occurredAt: new Date(), vehicleIds: [] } });
    await owner.ptiPolicyException.create({ data: { id: `${run}-exception`, orgId: orgA, driverId: `${orgA}-driver`, truckId: `${orgA}-truck`, occurrenceKey: run, reason: 'Fixture exception', authorizedById: 'fixture' } });
    for (const table of ['ExternalInspectionAttestation', 'PtiPolicyException']) {
      expect(await app(orgB, async db => (await db.query(`SELECT id FROM "${table}" WHERE "orgId"=$1`, [orgA])).rowCount)).toBe(0);
      expect(await app(orgA, async db => (await db.query(`SELECT id FROM "${table}" WHERE "orgId"=$1`, [orgA])).rowCount)).toBe(1);
      for (const statement of [`DELETE FROM "${table}"`, `UPDATE "${table}" SET "orgId"=$1`]) {
        await expect(app(orgA, db => db.query(statement, statement.includes('$1') ? [orgA] : []))).rejects.toMatchObject({ code: '42501' });
      }
    }
  });
  it('composite foreign keys reject cross-tenant load or rig evidence even for the owner', async () => {
    await expect(owner.externalInspectionAttestation.create({ data: { orgId: orgA, loadId: `${orgB}-load`, driverId: `${orgA}-driver`, actorUserId: 'fixture', requestId: randomUUID(), providerId: 'central_dispatch', policyVersion: 1, response: 'submitted', occurredAt: new Date(), vehicleIds: [] } })).rejects.toMatchObject({ code: 'P2003' });
    await expect(owner.ptiPolicyException.create({ data: { orgId: orgA, driverId: `${orgA}-driver`, truckId: `${orgB}-truck`, occurrenceKey: randomUUID(), reason: 'Fixture cross-tenant attempt', authorizedById: 'fixture' } })).rejects.toMatchObject({ code: 'P2003' });
  });
});
