/**
 * Release guard: PLACEHOLDER LEGAL COPY MAY NOT SHIP.
 *
 * The condition attestation puts a sentence on a signed bill of lading. The
 * owner writes that sentence; an agent inventing it is the failure this program
 * exists to prevent. So both placeholders carry a marker token INSIDE the
 * rendered string, and this guard fails the build while any marker exists.
 *
 * ── WHY IT IS WIRED TO THE EAS BUILD AND NOT TO `npm run build` ─────────────
 *
 * Two vehicles can carry the copy to a human:
 *
 *   1. The mobile binary, built by EAS. `apps/mobile/package.json` runs
 *      `eas-build-post-install` on the builder, which is where this guard runs.
 *      A red guard fails the EAS build itself.
 *   2. The production web deploy, which renders the printed BOL. Merging the
 *      release branch IS that deploy, and PR C may merge before the copy is
 *      written — so failing `npm run build` would block the whole repository
 *      on one unwritten sentence.
 *
 * Blocking (1) is enough to keep the placeholder off a phone, and the chain is
 * this: the column is written only by the sign route, only for a client that
 * declares `conditionCapture=v2`, and the only declaring client is the mobile
 * binary — which cannot be built while this guard is red.
 *
 * It is NOT the only thing standing between a placeholder and paper, and this
 * guard does not claim to be. `src/lib/inspection-attestation-copy.ts` carries
 * a RENDER-TIME belt that refuses to print any sentence still carrying the
 * marker, whatever wrote the row. That is the defence that covers rows this
 * build gate can never see — a hand-rolled request, a fixture, a restored
 * backup — because rows outlive builds. This guard's job is narrower and
 * cleaner: keep unwritten copy from being COMPILED INTO a driver's binary.
 *
 * ── SCOPE, AND WHY MATCHING IS RAW ─────────────────────────────────────────
 *
 * The whole shipped source of BOTH packages, not just the copy module. A guard
 * scoped to the file it already knows about protects nothing: the realistic way
 * placeholder copy ships is somebody pasting a marked sentence into a NEW
 * string somewhere else.
 *
 * The match is against RAW source, with no comment stripping. Stripping was the
 * obvious choice and it was wrong twice over. `//` inside a string literal — a
 * URL is the everyday case — makes a line-comment stripper eat the rest of the
 * line, so a marker in `"https://x/ [MARKER]"` disappears and the guard goes
 * green over shipped placeholder text. And a stripper that is right about
 * strings is a JavaScript parser, which is a lot of machinery for a gate whose
 * whole value is that it cannot be argued with.
 *
 * THE CONVENTION THAT MAKES RAW MATCHING LIVABLE: prose that needs to talk
 * about the token spells it in assembled or split form, the way this file's own
 * `PENDING_MARKER` does. Nothing here contains the literal token, which is why
 * running the guard over this repository does not trip on these paragraphs.
 */
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { releaseError } from './release-guard-errors.mjs';

export const PENDING_OWNER_COPY_CONTRACT = 'pending-owner-copy-v1';

/**
 * The token, assembled rather than spelled.
 *
 * Written whole, this guard would match ITSELF and could never pass — and the
 * "fix" for that is an exclusion, which is how a guard quietly stops covering
 * the file it was written for.
 */
export const PENDING_MARKER = ['OWNER', 'COPY', 'PENDING'].join('_');

/** Every directory whose source can reach a driver or a printed page. */
export const GUARDED_ROOTS = [
  join('apps', 'mobile', 'src'),
  join('src'),
];

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const SKIP_DIRECTORIES = new Set(['node_modules', '.expo', '.next', 'dist', 'build']);

/**
 * Test files are not shipped source, and the exclusion is NARROW on purpose.
 *
 * The suite that keeps this guard meaningful has to name the marker in code —
 * it asserts that the two owed sentences still carry it, so the guard cannot go
 * green over invented legal language. Nothing imports a test file, so none of
 * them is in the Metro bundle or the Next build, and a marker here cannot reach
 * a driver or a page.
 *
 * "Nothing imports a test file" is an ASSUMPTION, and the exclusion is only as
 * good as it. So it is checked rather than believed: `findTestNamedImports`
 * below fails the guard if any shipped module imports a test-named one, which
 * is the route by which a `foo.spec.ts` full of placeholder copy would become
 * real bundled source while this filename filter waved it through.
 */
export function isTestFile(fileName) {
  return /\.(test|spec)\.[cm]?[jt]sx?$/.test(fileName);
}

async function* walk(directory) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRECTORIES.has(entry.name)) continue;
      yield* walk(full);
      continue;
    }
    if (!entry.isFile()) continue;
    const dot = entry.name.lastIndexOf('.');
    if (dot === -1) continue;
    if (!SOURCE_EXTENSIONS.has(entry.name.slice(dot))) continue;
    if (isTestFile(entry.name)) continue;
    yield full;
  }
}

/**
 * Every guarded, SHIPPED file that still carries the marker, repository-relative.
 *
 * RAW match, no comment stripping — see the header. `roots` is a parameter so
 * the test can drive real trees it builds itself rather than asserting against a
 * regex over this file.
 */
export async function findPendingOwnerCopy(repositoryRoot, roots = GUARDED_ROOTS) {
  const hits = [];
  for (const root of roots) {
    for await (const file of walk(resolve(repositoryRoot, root))) {
      const source = await readFile(file, 'utf8');
      if (!source.includes(PENDING_MARKER)) continue;
      hits.push(relative(repositoryRoot, file));
    }
  }
  return hits.sort();
}

/** A specifier ending in a test-suffixed module name, from an import/require/
 *  dynamic-import form. Extension optional, because TS specifiers omit it. */
const TEST_NAMED_SPECIFIER =
  /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"]([^'"]*\.(?:test|spec)(?:\.[cm]?[jt]sx?)?)['"]/g;

/**
 * Shipped modules that import a TEST-NAMED module — the hole in `isTestFile`.
 *
 * The filename filter assumes a `*.spec.ts` is never bundled. That assumption
 * is true today and nothing enforced it, so `foo.spec.ts` full of placeholder
 * copy plus one ordinary import from a screen would have shipped the marker
 * with the guard fully green. Checked here rather than assumed.
 */
export async function findTestNamedImports(repositoryRoot, roots = GUARDED_ROOTS) {
  const hits = [];
  for (const root of roots) {
    for await (const file of walk(resolve(repositoryRoot, root))) {
      const source = await readFile(file, 'utf8');
      for (const match of source.matchAll(TEST_NAMED_SPECIFIER)) {
        hits.push(`${relative(repositoryRoot, file)} -> ${match[1]}`);
      }
    }
  }
  return hits.sort();
}

export async function verifyPendingOwnerCopy(repositoryRoot, roots = GUARDED_ROOTS) {
  const hits = await findPendingOwnerCopy(repositoryRoot, roots);
  const imports = await findTestNamedImports(repositoryRoot, roots);
  if (hits.length === 0 && imports.length === 0) return hits;
  throw releaseError(
    'IOS_RELEASE_PENDING_OWNER_COPY',
    [
      hits.length > 0
        ? [
            `${PENDING_OWNER_COPY_CONTRACT}: placeholder legal copy is still in the source.`,
            `The owner has not written this text yet, and it renders on a signed bill of lading.`,
            `Remove the ${PENDING_MARKER} marker only by replacing the copy it marks.`,
            ...hits.map((file) => `  - ${file}`),
          ].join('\n')
        : null,
      imports.length > 0
        ? [
            `${PENDING_OWNER_COPY_CONTRACT}: shipped source imports a TEST-NAMED module.`,
            `This guard skips *.test.* and *.spec.* files because nothing bundles them.`,
            `An import makes that false, and the skipped file becomes shipped source.`,
            ...imports.map((entry) => `  - ${entry}`),
          ].join('\n')
        : null,
    ]
      .filter(Boolean)
      .join('\n\n')
  );
}

const HERE = dirname(fileURLToPath(import.meta.url));
/** apps/mobile/scripts -> apps/mobile -> apps -> repository root. */
export const REPOSITORY_ROOT = resolve(HERE, '..', '..', '..');

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  try {
    await verifyPendingOwnerCopy(REPOSITORY_ROOT);
    process.stdout.write(`${PENDING_OWNER_COPY_CONTRACT}: no placeholder copy in the shipped source.\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
