import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

import {
  PENDING_MARKER,
  REPOSITORY_ROOT,
  findPendingOwnerCopy,
  findTestNamedImports,
  verifyPendingOwnerCopy,
} from './verify-pending-owner-copy.mjs';

/**
 * The guard is driven over REAL trees this test builds, never over a regex
 * assertion about its own source. A guard asserted by reading itself proves
 * only that somebody wrote the words.
 */
async function tree(files) {
  const root = await mkdtemp(join(tmpdir(), 'pending-owner-copy-'));
  for (const [relativePath, contents] of Object.entries(files)) {
    const full = join(root, relativePath);
    await mkdir(join(full, '..'), { recursive: true });
    await writeFile(full, contents, 'utf8');
  }
  return root;
}

test('passes a tree whose copy is finished', async () => {
  const root = await tree({
    'src/copy.ts': 'export const SENTENCE = "Driver reported no damage.";\n',
    'apps/mobile/src/screen.tsx': 'export const LABEL = "No damage found";\n',
  });
  try {
    assert.deepEqual(await findPendingOwnerCopy(root), []);
    assert.deepEqual(await verifyPendingOwnerCopy(root), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('FAILS on a marker in a NEW string in a file the guard has never heard of', async () => {
  // The realistic route the defect takes. Nobody edits the copy module to ship
  // placeholder text — somebody pastes a marked sentence into a new component.
  // A guard that only knew about `src/lib/inspection-attestation-copy.ts` would
  // be green here, and green would read as coverage.
  const root = await tree({
    'src/lib/inspection-attestation-copy.ts':
      'export const DONE = "Driver reported no damage.";\n',
    'src/components/some-new-print-block.tsx':
      `export const DRAFT = "[${PENDING_MARKER}] a sentence nobody approved";\n`,
  });
  try {
    assert.deepEqual(await findPendingOwnerCopy(root), [
      'src/components/some-new-print-block.tsx',
    ]);
    await assert.rejects(verifyPendingOwnerCopy(root), (error) => {
      assert.equal(error.code, 'IOS_RELEASE_PENDING_OWNER_COPY');
      assert.match(error.message, /some-new-print-block\.tsx/);
      return true;
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('FAILS on a marker inside the mobile package too', async () => {
  // Both packages are guarded. Driver-visible copy and printed copy are two
  // different surfaces and the marker must not be shippable on either.
  const root = await tree({
    'apps/mobile/src/screens/new-sheet.tsx':
      `const COPY = "${PENDING_MARKER} placeholder";\nexport default COPY;\n`,
  });
  try {
    assert.deepEqual(await findPendingOwnerCopy(root), [
      'apps/mobile/src/screens/new-sheet.tsx',
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('FAILS on a marker in a string on a line that also contains a URL', async () => {
  // THE FALSE GREEN THAT COMMENT STRIPPING CAUSED. `//` inside a string literal
  // is not a comment, but a line-comment stripper eats the rest of the line
  // anyway — so shipped placeholder text sitting after a URL vanished from the
  // scan and the guard passed. The match is raw now, and this is the case that
  // says so.
  const root = await tree({
    'src/lib/copy.ts': `export const S = "see https://example.test/terms — [${PENDING_MARKER}] draft";\n`,
  });
  try {
    assert.deepEqual(await findPendingOwnerCopy(root), ['src/lib/copy.ts']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the raw match is why prose must SPLIT the token, and the repo obeys that', async () => {
  // The cost of raw matching, stated and then measured. Any file that spells
  // the token in prose fails the guard, so documentation refers to it in
  // assembled form — the guard's own PENDING_MARKER is the pattern, and since
  // the owner's copy landed (2026-08-16) the copy module assembles both its
  // marker VALUE and its IDENTIFIER for the same reason. If this ever reds,
  // the fix is to split the token in the offending file, NOT to reintroduce
  // stripping and NOT to add an exclusion.
  const hits = await findPendingOwnerCopy(REPOSITORY_ROOT);
  assert.deepEqual(hits, []);
});

test('FAILS when shipped source imports a TEST-NAMED module', async () => {
  // The hole in the filename filter, closed. `isTestFile` waves a `*.spec.ts`
  // through on the assumption that nothing bundles it — so a spec-named module
  // full of placeholder copy plus one ordinary import from a screen would have
  // shipped the marker with the guard fully green.
  const root = await tree({
    'apps/mobile/src/copy.spec.ts': `export const C = "[${PENDING_MARKER}] draft";\n`,
    'apps/mobile/src/screens/thing.tsx':
      "import { C } from '../copy.spec';\nexport const X = C;\n",
  });
  try {
    // The marker file itself is still skipped by name — that is the point.
    assert.deepEqual(await findPendingOwnerCopy(root), []);
    assert.deepEqual(await findTestNamedImports(root), [
      'apps/mobile/src/screens/thing.tsx -> ../copy.spec',
    ]);
    await assert.rejects(verifyPendingOwnerCopy(root), (error) => {
      assert.equal(error.code, 'IOS_RELEASE_PENDING_OWNER_COPY');
      assert.match(error.message, /imports a TEST-NAMED module/);
      return true;
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('does not flag an ordinary import that merely mentions a test directory', async () => {
  // The specifier must END in a test suffix. Matching "test" anywhere would red
  // on `@/test-utils` and on this repository's own `test/` directory, and a
  // guard that reds on the innocent case gets disabled.
  const root = await tree({
    'src/a.ts': "import x from './test-utils';\nimport y from '../testing/fixture';\nexport const z = [x, y];\n",
  });
  try {
    assert.deepEqual(await findTestNamedImports(root), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('skips test files, and ONLY because of the name', async () => {
  // The suite that keeps this guard meaningful must name the marker in code.
  // The exclusion is therefore narrow, and the second half of this case is what
  // stops it widening: identical content under a shipped name still fails.
  const root = await tree({
    'src/lib/thing.test.ts': `expect(x).toContain("${PENDING_MARKER}");\n`,
    'apps/mobile/src/thing.spec.tsx': `const C = "${PENDING_MARKER}";\n`,
  });
  try {
    assert.deepEqual(await findPendingOwnerCopy(root), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }

  const shipped = await tree({
    'src/lib/thing.ts': `expect(x).toContain("${PENDING_MARKER}");\n`,
  });
  try {
    assert.deepEqual(await findPendingOwnerCopy(shipped), ['src/lib/thing.ts']);
  } finally {
    await rm(shipped, { recursive: true, force: true });
  }
});

test('ignores files that are not source', async () => {
  const root = await tree({
    'src/fixture.json': `{"copy":"${PENDING_MARKER}"}`,
    'src/README.md': `${PENDING_MARKER}`,
  });
  try {
    assert.deepEqual(await findPendingOwnerCopy(root), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('resolves the repository root from the scripts directory', async () => {
  // If this is wrong the guard scans an empty tree and passes forever — the
  // silent failure mode of every path-based check. The pending era proved
  // reach by finding the marked copy module; with the copy landed the scan is
  // rightly empty, so reach is proven by reading a sentinel file that is
  // definitely there — a broken root resolution fails this readFile loudly
  // instead of letting an empty walk pass as green.
  const sentinel = await readFile(
    resolve(REPOSITORY_ROOT, 'src', 'lib', 'inspection-attestation-copy.ts'),
    'utf8'
  );
  assert.match(
    sentinel,
    /pickupAttestedSentence/,
    'REPOSITORY_ROOT must resolve to the real repository'
  );
  const seen = [];
  for (const root of ['apps/mobile/src', 'src']) {
    seen.push(...(await findTestNamedImports(REPOSITORY_ROOT, [root])));
  }
  assert.deepEqual(seen, [], 'no shipped module may import a test-named one');
  assert.deepEqual(
    await findPendingOwnerCopy(REPOSITORY_ROOT, ['src/lib']),
    [],
    'the landed copy module must scan clean'
  );
});
