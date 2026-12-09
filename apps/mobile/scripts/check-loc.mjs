import { readFile, readdir } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_LINES = 600;
const INCLUDED_EXTENSIONS = new Set([
  '.cjs',
  '.js',
  '.mjs',
  '.ts',
  '.tsx',
]);
// Every mobile source file is under the ceiling. Add an entry here only to
// grandfather a file that is already over it, never to raise the bar for new
// work — and delete the entry the moment the file drops back under 600.
const EXISTING_OVER_LIMIT = new Map([]);
const mobileDirectory = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..'
);

async function sourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return sourceFiles(path);
      return INCLUDED_EXTENSIONS.has(extname(entry.name))
        ? [path]
        : [];
    })
  );
  return nested.flat();
}

const roots = ['scripts', 'src'].map((name) =>
  join(mobileDirectory, name)
);
const files = (await Promise.all(roots.map(sourceFiles))).flat();
const violations = [];
for (const path of files) {
  const source = await readFile(path, 'utf8');
  const relativePath = path.slice(mobileDirectory.length + 1);
  const lines = source.endsWith('\n')
    ? source.split('\n').length - 1
    : source.split('\n').length;
  const pinnedLines = EXISTING_OVER_LIMIT.get(relativePath);
  if (
    lines > MAX_LINES &&
    (pinnedLines === undefined || lines > pinnedLines)
  ) {
    violations.push({
      lines,
      path: relativePath,
    });
  }
  if (pinnedLines !== undefined && lines <= MAX_LINES) {
    violations.push({
      lines,
      path: `${relativePath} (remove stale LOC allowlist entry)`,
    });
  }
}
if (violations.length > 0) {
  for (const violation of violations) {
    console.error(
      `${violation.path}: ${violation.lines} lines exceeds ${MAX_LINES}`
    );
  }
  process.exitCode = 1;
} else {
  console.log(
    `Mobile LOC gate passed for ${files.length} files (max ${MAX_LINES}).`
  );
}
