import { readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * SSR-stability guard (plan §3, panel BLOCKER 1): `lightConfig` from
 * src/theme/tokens.ts must be the ONLY `ThemeConfig` ever mounted on an
 * antd `<ConfigProvider>` anywhere in the app. A second, family-local
 * `<ConfigProvider theme={...}>` — even one that only overrides a single
 * token for one screen — would either (a) diverge from `lightConfig` and
 * silently break identity, or (b) if it ever read `resolvedTheme` from
 * next-themes to pick a theme, reintroduce the exact light-flash/hydration
 * mismatch this whole architecture exists to avoid (dark mode ships as a
 * static CSS-var override sheet, never a runtime theme switch). This test
 * enforces "one mount point" structurally: exactly one file under src/ may
 * import `ConfigProvider` from `antd`.
 */
const srcRoot = resolve(process.cwd(), "src");
const TMA_DIR = join(srcRoot, "components", "tma");

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (full.startsWith(TMA_DIR)) continue; // BD-2: antd never enters the TMA tree.
      walkSourceFiles(full, out);
    } else if (extname(full) === ".ts" || extname(full) === ".tsx") {
      out.push(full);
    }
  }
  return out;
}

// Matches a named import of `ConfigProvider` from the `antd` package,
// including an aliased form (`ConfigProvider as AntdConfigProvider`, used
// by src/app/providers.tsx to avoid a name collision with next-themes'
// own ThemeProvider-adjacent naming conventions).
const IMPORTS_ANTD_CONFIG_PROVIDER =
  /import\s*\{[^}]*\bConfigProvider\b(?:\s+as\s+\w+)?[^}]*\}\s*from\s*["']antd["']/;

// generate-antd-dark-css.ts also imports ConfigProvider — but only to
// SSR-render an offscreen coverage harness under Node at BUILD/TEST time
// (never part of the browser render tree, never reached by a real
// request). That is a codegen input, not a second live mount point, so it
// is the one deliberate exception to "exactly one file".
const CODEGEN_EXCEPTION = resolve(srcRoot, "theme", "generate-antd-dark-css.ts");

// A test file is never a RUNTIME mount point — which is the word this
// assertion's own title uses. Next compiles only the app import graph and a
// *.test.ts is never in it (vitest owns them). A ConfigProvider inside a test is
// an offscreen Node SSR fixture: exactly the category CODEGEN_EXCEPTION above
// already exempts, just written as one hardcoded filename instead of the idea it
// stands for.
//
// Without this the guard failed on src/components/kit/app-shell/nav-items.test.ts,
// which renders a Menu under the SHIPPED lightConfig to assert its icon and
// spacing survive. That test violates neither clause of the harm this guard
// describes: it does not diverge from lightConfig and it does not read
// resolvedTheme. Meanwhile src/theme/antd-color-compat.test.ts mounts
// ConfigProvider with BOTH configs and has always passed, purely because it
// writes `import * as Antd from "antd"` and the named-import regex cannot see
// it. Enforcing against one test while silently exempting another on import
// syntax is a coincidence, not a rule.
const IS_TEST_FILE = /\.(?:test|spec)\.tsx?$/;

describe("single antd ConfigProvider mount point (plan §3 SSR-stability guard)", () => {
  it("is imported from exactly one RUNTIME file: src/app/providers.tsx", () => {
    const mounts = walkSourceFiles(srcRoot)
      // Filtered FIRST so the several hundred test files are never read.
      .filter((file) => !IS_TEST_FILE.test(file))
      .filter((file) => IMPORTS_ANTD_CONFIG_PROVIDER.test(readFileSync(file, "utf8")))
      .filter((file) => file !== CODEGEN_EXCEPTION);

    expect(mounts).toEqual([resolve(srcRoot, "app", "providers.tsx")]);
  });
});
