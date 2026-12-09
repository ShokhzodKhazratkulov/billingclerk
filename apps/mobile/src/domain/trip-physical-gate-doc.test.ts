import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  '..'
);

const gate = readFileSync(
  path.join(REPO_ROOT, 'docs/mobile/phase-5/PHYSICAL_DEVICE_GATE.md'),
  'utf8'
);
const plan = readFileSync(
  path.join(REPO_ROOT, 'docs/TRIP_BASED_EXPERIENCE_IMPLEMENTATION_PLAN.md'),
  'utf8'
);
const normalizedGate = gate.replace(/\s+/g, ' ');

describe('native Trip physical-device graduation evidence', () => {
  it('requires Direct regression proof and a separate Trip execution lane', () => {
    expect(gate).toContain('Status: **OPEN — no passing Trip run is recorded.**');
    expect(gate).toContain('## Lane 1 — Direct Load camera and offline integrity');
    expect(gate).toContain('## Lane 2 — Native Trip execution');
    expect(gate).toContain('A pass in one lane never substitutes for the other.');
  });

  it('covers the physical-only Trip observations that automation cannot prove', () => {
    for (const required of [
      'real camera',
      'GPS permission',
      'Airplane Mode',
      'APNs',
      'Acknowledge Trip',
      'Start Trip',
      'Arrived',
      'process-kill replay',
      'multi-VIN final-delivery COD',
      'Review updated Trip',
      'one `TripCommand` row per stable request id',
    ]) {
      expect(gate).toContain(required);
    }
  });

  it('pins the isolated pilot and evidence required for a real pass', () => {
    expect(gate).toContain('isolated `org_trip_pilot` organization');
    expect(normalizedGate).toContain('Do not use JKX / `org_default` freight.');
    expect(gate).toContain('| Overall result | **OPEN** |');
    expect(gate).toContain('production query/export proving exact command');
    expect(normalizedGate).toContain(
      'Polling, manual refresh, or typing a URL does not satisfy'
    );
  });

  it('keeps P-4 bound to both mandatory device lanes', () => {
    expect(plan).toMatch(
      /\| \*\*P-4\*\* \|[^\n]+both mandatory lanes[^\n]+Direct Load integrity[^\n]+Trip APNs\/offline execution\/multi-VIN COD\/stale-plan recovery/
    );
  });
});
