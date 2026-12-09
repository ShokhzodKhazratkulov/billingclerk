#!/usr/bin/env node
/**
 * Mirror the generated Haulspan brand tokens into the mobile app.
 *
 * The shared generator (`scripts/generate-brand-tokens.mjs`) is deliberately
 * WEB-ONLY — `src/brand/technical-contracts.test.ts` asserts it mentions
 * neither `apps/mobile` nor a mobile output, and that narrowing is the owner's
 * call. So mobile does not extend it. It mirrors its TypeScript output instead.
 *
 * Metro cannot resolve across the monorepo boundary, which is why the mobile
 * adapter needs its own copy rather than an import (handoff §7). The copy is
 * byte-identical to the web artifact, so there is exactly one generator and one
 * token source; this script only moves bytes and never re-derives them.
 *
 *   node apps/mobile/scripts/sync-brand-tokens.mjs           # write
 *   node apps/mobile/scripts/sync-brand-tokens.mjs --check   # verify only
 *
 * `--check` exits non-zero when the copy has drifted, so CI fails loudly rather
 * than shipping a mobile palette that no longer matches the web one.
 */
import { readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..", "..", "..");

const WEB_SOURCE = resolve(REPO_ROOT, "src/theme/generated/brand-tokens.ts");
const MOBILE_TARGET = resolve(
  REPO_ROOT,
  "apps/mobile/src/design/generated/brand-tokens.ts"
);

async function readOrNull(path) {
  try {
    return await readFile(path, "utf8");
  } catch (cause) {
    if (cause && cause.code === "ENOENT") return null;
    throw cause;
  }
}

export async function syncBrandTokens({ check = false } = {}) {
  const web = await readOrNull(WEB_SOURCE);
  if (web === null) {
    throw new Error(
      `Web brand tokens are missing at ${relative(REPO_ROOT, WEB_SOURCE)}. ` +
        "Run `npm run generate:brand-tokens` first."
    );
  }

  const current = await readOrNull(MOBILE_TARGET);
  if (current === web) return { changed: false };

  if (check) {
    throw new Error(
      `${relative(REPO_ROOT, MOBILE_TARGET)} has drifted from ` +
        `${relative(REPO_ROOT, WEB_SOURCE)}. ` +
        "Run `node apps/mobile/scripts/sync-brand-tokens.mjs` and commit the result."
    );
  }

  await writeFile(MOBILE_TARGET, web, "utf8");
  return { changed: true };
}

const isDirectExecution =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  const check = process.argv.slice(2).includes("--check");
  syncBrandTokens({ check })
    .then(({ changed }) => {
      const target = relative(REPO_ROOT, MOBILE_TARGET);
      console.log(
        check
          ? `Verified ${target} matches the web brand tokens.`
          : changed
            ? `Updated ${target} from the web brand tokens.`
            : `${target} already matches the web brand tokens.`
      );
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
