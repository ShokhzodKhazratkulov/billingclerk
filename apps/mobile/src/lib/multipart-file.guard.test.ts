import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

/**
 * Guard for the dead multipart upload (C-74, D-2026-0908-34).
 *
 * React Native's proprietary file part — an object literal `{ uri, name, type }`
 * lied about as a `Blob` — is NOT a shape the runtime this app actually runs on
 * can serialize. Expo's winter `fetch` is installed over the global and its
 * `convertFormDataAsync` accepts a string, a real `Blob`, or an object with
 * `bytes()`; anything else throws `Unsupported FormDataPart implementation`
 * while the request is being BUILT, so nothing is ever sent. Every multipart
 * upload in the app was dead in every build since that runtime became the
 * global, and the outbox reported it to drivers as "offline".
 *
 * `multipartFile` (`lib/multipart-file.ts`) is the one shape that works. This
 * guard exists because the dead shape is what every RN tutorial teaches and
 * what an autocomplete will suggest: it reads like idiomatic React Native and
 * type-checks (behind a cast), so nothing else in the suite would notice it
 * coming back. The companion `multipart-file.test.ts` pins the LIBRARY side —
 * that the accepted shapes are still what we think they are.
 *
 * Comments are stripped first: a guard that can match its own explaining
 * comment protects nothing, and this file names the banned shape repeatedly.
 */

const MOBILE_ROOT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  '..',
  '..'
);

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

/** Every tracked hand-authored source file under `src` (never its tests). */
function sourceFiles(): string[] {
  return execFileSync('git', ['ls-files', 'src'], {
    cwd: MOBILE_ROOT,
    encoding: 'utf8',
  })
    .split('\n')
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    // `git ls-files` reads the INDEX, and a file deleted in the working tree
    // but not yet staged is still listed there. The guard's subject is the
    // source that exists, so a path the tree no longer has is skipped rather
    // than crashing the whole suite on ENOENT.
    .filter((file) => existsSync(path.join(MOBILE_ROOT, file)))
    .sort();
}

function read(relative: string): string {
  return stripComments(readFileSync(path.join(MOBILE_ROOT, relative), 'utf8'));
}

/** `{ uri … } as unknown as Blob` — the dead part, laundered through a cast. */
const URI_PART_CAST = /\{\s*uri\b[^{}]*\}\s*as\s+unknown\s+as\s+(?:Blob|File)\b/;
/** `form.append('file', { uri … })` — the dead part, handed straight to a body. */
const URI_PART_APPENDED = /\.(?:append|set)\(\s*[^()]*\{\s*uri\b/;

const TRANSPORTS = ['src/pti/pti-transport.ts', 'src/inspection/transport.ts'];

describe('multipart file parts', () => {
  it('never builds a React Native `{ uri }` part anywhere in src', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles()) {
      const stripped = read(file);
      if (URI_PART_CAST.test(stripped)) {
        offenders.push(`${file}: { uri … } cast to a Blob`);
      }
      if (URI_PART_APPENDED.test(stripped)) {
        offenders.push(`${file}: { uri … } appended to a form body`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('routes every uploading transport through multipartFile', () => {
    for (const transport of TRANSPORTS) {
      const source = read(transport);
      expect(source).toMatch(
        /import\s*\{[^}]*\bmultipartFile\b[^}]*\}\s*from\s*'@\/lib\/multipart-file'/
      );
      expect(source).toMatch(/\bmultipartFile\(/);
    }
  });
});
