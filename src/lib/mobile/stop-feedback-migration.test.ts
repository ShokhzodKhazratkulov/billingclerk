import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const migration = readFileSync(
  'prisma/migrations/20260727210000_stop_experience_feedback/migration.sql',
  'utf8'
);

describe('stop experience feedback migration', () => {
  it('ships the tenant table with forced RLS in the creating migration', () => {
    expect(migration).toContain('CREATE TABLE "StopExperienceFeedback"');
    expect(migration).toContain(
      'ALTER TABLE "StopExperienceFeedback" ENABLE ROW LEVEL SECURITY'
    );
    expect(migration).toContain(
      'ALTER TABLE "StopExperienceFeedback" FORCE ROW LEVEL SECURITY'
    );
    expect(migration).toContain(
      'CREATE POLICY tenant_isolation ON "StopExperienceFeedback"'
    );
  });

  it('enforces one answer per phase and one meaning per client mutation ID', () => {
    expect(migration).toContain(
      '"StopExperienceFeedback_orgId_clientMutationId_key"'
    );
    expect(migration).toContain(
      '"StopExperienceFeedback_orgId_inspectionId_phase_driverId_key"'
    );
  });
});
