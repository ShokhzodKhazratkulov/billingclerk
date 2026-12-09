import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * R3-4 — the demo signature recorder must reach EVERY drain.
 *
 * The defect this guards: `InspectionSyncOptions.onDemoSigned` was optional,
 * and only ONE of the two call sites passed it. The background drain
 * (`offline-sync-provider.tsx`) did; the inspection screen's own foreground
 * send — the drain that "Finish delivery" actually runs — did not. Both
 * type-checked. In demo mode the signature was therefore never written into
 * the fixture, the `confirm-workflow` queued directly behind it was refused
 * `inspection_missing`, and the load could never advance: Today answered "A
 * vehicle on this load still needs its inspection" however many times the
 * driver tapped "Complete delivery".
 *
 * `tsc` is now the primary guard — the option is required. This file guards
 * the guard: it fails if the `?` comes back, if the call inside the demo
 * branch goes optional again, or if either call site stops passing it.
 *
 * Comments are stripped from every source read here, positives and negatives
 * alike, so neither this file's prose nor a call site's explaining comment can
 * satisfy an assertion over code that is gone.
 */
const MOBILE_SRC = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  '..'
);

function code(file: string): string {
  return readFileSync(path.join(MOBILE_SRC, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
}

const SYNC = code('inspection/sync.ts');
const PROVIDER = code('providers/offline-sync-provider.tsx');
const SCREEN = code('screens/inspection-screen.tsx');

describe('every syncInspectionSession call site records the demo signature', () => {
  it('declares onDemoSigned as REQUIRED, not optional', () => {
    expect(SYNC).toMatch(/\n\s*onDemoSigned:\s*\(/);
    expect(SYNC).not.toMatch(/onDemoSigned\?:/);
  });

  it('calls it unconditionally in the demo sign-inspection branch', () => {
    // `options.onDemoSigned?.(` is the exact shape that let the omission be
    // silent at runtime as well as at compile time.
    expect(SYNC).toContain('options.onDemoSigned(');
    expect(SYNC).not.toContain('options.onDemoSigned?.(');
  });

  it('is passed by BOTH call sites, not just the background drain', () => {
    for (const [name, source] of [
      ['offline-sync-provider.tsx', PROVIDER],
      ['inspection-screen.tsx', SCREEN],
    ] as const) {
      const call = source.indexOf('syncInspectionSession(');
      expect(call, `${name} calls syncInspectionSession`).toBeGreaterThan(-1);
      const args = source.slice(call, source.indexOf('});', call));
      expect(args, `${name} passes onDemoSigned`).toContain('onDemoSigned');
    }
  });

  it('the screen passes the app provider recorder, not a local no-op', () => {
    // A stub would satisfy the assertion above and restore the defect: the
    // fixture row is written by the provider's `recordDemoSignature` and
    // nothing else can write it.
    expect(SCREEN).toContain('onDemoSigned: recordDemoSignature');
    expect(SCREEN).toMatch(/recordDemoSignature,[\s\S]{0,120}\}\s*=\s*useApp\(\)/);
  });
});
