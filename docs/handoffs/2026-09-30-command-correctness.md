# Haulspan Command correctness batch — 2026-09-30

## Scope and checkout

Local task branch `codex/haulspan-correctness-20260930`, starting from clean
`646585f3e924b51c3714fe4673a25db996a9cebd` (main / merge #497). No commit, push,
PR publication, deployment, production data access/mutation, cloud configuration,
secret access, or mobile source/release changes were performed. Changes remain
reviewable in the working tree. Repository compatibility identifiers are intact.

Read AGENTS, README, engineering standards, defect classes/relevant entries,
September 26 handoffs, local React guidance, and bundled Next 16.3.3 client/router
docs before component changes. PR #455 remains open and conflicted at
`511a1e0bb02b0d7fd1341eabade63b56ccacd352`; its money patch was inspected directly.
Do not wholesale port it: it changes signed rounding, prefix/exponent parsing,
and installment allocation and includes a larger schedule migration.

## Changes

- Decimal dollars round using decimal digits and BigInt before Number conversion.
  `1.005` becomes 101 cents and `10.075` becomes 1008 cents. Strict/nonnegative
  boundaries reject unsafe cents before Number conversion. Preserve absence,
  zero, prefix parsing, exponent inputs, negative zero and signed ties toward
  positive infinity. Lenient unsafe overflow remains its existing contract.
- Typed command search finds Pages and Actions, including original sidebar labels.
  Uses existing `canAccessRoute` and `canCreateDispatchLoad` authorities plus the
  Trips feature flag. Recent URL checks normalize query-bearing paths and discard
  malformed/external URLs; this is visibility filtering, not tenant isolation.
- Pending, failed and empty searches have distinct accessible feedback. Previous
  query results are hidden while debounce catches up. Server-ranked data is not
  filtered again by client text. Selected loads include the exact `load` ID.
- Added focused money, rendered palette and hook-projection regression tests and
  appended defect-log evidence. No historical financial records were migrated.

## Independent review

An independent reviewer inspected the diff and ran Node 24 edge probes. It found
no blocking money issue and caught a malformed-recent-URL render exception on the
second pass; that exception is now caught and regression-covered. The rendered
palette tests mock primitive components and state, so they prove rendering and
callback wiring, not actual browser focus/keyboard/Back interaction.

## Verification environment and limitations

Node 24.19.0. Normal dependency installation is blocked by HTTP 403 from the
configured SheetJS 0.20.3 tarball. `npm ci` also encounters the documented Linux
lockfile incompleteness. An isolated `/tmp/haulspan-deps` installation omits ONLY
SheetJS and is linked as ignored `node_modules`; repository package files were
not changed. It resolves package ranges and is not a locked release environment.
Prisma generation is blocked by HTTP 403 from binaries.prisma.sh; no checksum
guard was disabled. PostgreSQL 18 Docker pull receives HTTP 403, including outside
the sandbox; no disposable database was started and no live-DB claim is made.

Checks and final results are recorded below after completion. Evidence logs are
under `/tmp/haulspan-*.log` in this environment. Do not substitute this partial
setup for the fresh PG18, migrations, non-bypass runtime roles and ACC1 activation
recipe required by CI. `npm run build` was not used because it invokes migrations;
the direct `next build --webpack` verification cannot migrate any database.

## Prioritized next work

1. Restore reproducible dependency/database tooling and complete tsc, lint, full
   root tests, production build and browser smoke before considering release.
2. Security slice: scope recent labels to stable actor/org identity and reproduce
   company-switch/sign-out and two-tab stale-workspace behavior. Current `useMe`
   lacks those stable IDs; do not use email as a substitute. Existing route grants
   remain visibility only. Reproduce stale-tab intent before claiming an exploit.
3. Money slice: safe installment allocation plus persisted/versioned schedules.
   `splitCents(2,4)` remains `[1,1,1,-1]`; changing current first-part rounding
   affects `nextDrawCents` and draw counting. This needs the compatibility plan and
   explicit production migration approval, not a standalone helper swap.
4. Invoice-grain dashboard AR deduplication: reproduce against current accessorial
   and operational-money logic, then reconcile tile/drill/export totals. Review
   PR #455 overlap without replacing newer logic. This is a suitable next local
   correctness slice once the first batch can pass its gates.
5. Bound synchronous workbook parsing by execution time, output size and memory.
   Current official SheetJS version is already 0.20.3; an old vulnerable-version
   claim would be stale. Worker/deadline deployment measurements are still needed.

No additional owner decision is needed for local reproductions or bounded tests.
Schedule migration/production rollout, native workspace-header compatibility,
cloud/network policy changes and any deployment remain separate authorizations.

## Final commands and results

| Check | Result |
| --- | --- |
| `vitest run src/lib/money*.test.ts src/lib/hooks/use-search.test.ts src/components/command-palette.test.ts src/lib/nav-access.test.ts src/lib/dispatch-week-signals.test.ts` | **7 files, 138 passed, 0 failed/skipped** on final code |
| Existing native expense-form source/test copied unchanged to isolated temporary harness | **1 file, 13 passed**; normal native invocation could not resolve `expo/tsconfig.base`. This is shared-caller evidence, not the mobile gate. |
| ESLint on the six changed TS/TSX files | **Exit 0**, no diagnostics |
| `node scripts/check-loc.mjs`; `git diff --check` | **Pass**. New test files also measured below 600 lines. |
| `NODE_OPTIONS=--max-old-space-size=6144 tsc --noEmit` | **Exit 2**, 2,300 diagnostics including absent generated Prisma exports and absent `xlsx`; no final touched-file diagnostics. |
| `npm run lint` | **Exit 1**, **40 errors / 27 warnings** under partial dependency resolution. Diagnostics are outside touched files; no baseline comparison was performed, so they are **not classified as preexisting**. |
| `npm test` | **Failed**: 249 failed / 996 passed / 35 skipped files (1,280 total); **6 failed / 9,181 passed / 275 skipped tests** (9,462 collected). Most failed suites could not load without generated Prisma / SheetJS. This is not a green integration gate. |
| `vitest run tests/eslint-roadside-write-guard.test.ts src/lib/antd-migration-guard.test.ts src/lib/no-direct-paidAmountCents-write.test.ts --maxWorkers=1` | **3 files / 17 tests passed** on isolated rerun after four tests timed out at 5 seconds during the broad concurrent attempt. Timeouts were not weakened. |
| `git fetch origin main:refs/remotes/origin/main release/mobile-pti-push-20260812:refs/remotes/origin/release/mobile-pti-push-20260812`; migration-contract-window rerun | Both refs fetched at the exact baseline SHA; **1 file / 20 tests passed**, resolving the two missing-ref test failures. No remote writes. |
| `next build --webpack` (direct, no migration script) | **Exit 1**: failed Geist, Geist Mono and Manrope Google Fonts fetches, and `Can't resolve 'xlsx'`. |
| PG18/RLS/ACC1 integration and real browser journeys | **Blocked / not run**. No count from another session is substituted for coverage. |

The six executed-test failures from the broad run passed on targeted reruns;
hundreds of suite-load failures remain unresolved. The final focused run is the
exact final-code evidence; the failed broad run is not claimed as final release
validation. Full gates require a fresh, complete environment and another run.

GitHub readback: PR #497 head `49a06518c72e4a609db51fd60440e84c64763bc0` has CI
run `36256042120` (run 998), completed/failure. All three jobs (`verify`, `mobile`,
`e2e`) have failure and no steps/logs returned by the connector. September 26's
handoff records a billing hold; this readback does not independently prove its
exact cause.

## Minimal setup needed to unblock verification

- Permit/download the existing official SheetJS tarball:
  `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` (currently HTTP 403).
- Permit Prisma engine/checksum downloads from `binaries.prisma.sh`, or supply a
  trusted matching local engine cache; then run `prisma generate`. Do not disable
  checksum verification to manufacture a green gate.
- Supply `postgres:18-alpine` locally or enable Docker registry/auth/layer access.
  The exact attempted pull failed at `https://registry-1.docker.io/v2/` with 403.
  Start a fresh disposable local DB, apply migrations, bootstrap CI's runtime/RLS
  roles and grants, and run the CI ACC1 reconciliation/activation recipe. The
  existing `.github/workflows/ci.yml` is the complete command authority.
- Permit build-time Google Fonts downloads (`fonts.googleapis.com` and its font
  assets), or provide the repository's already-approved equivalent build cache.
- Use the repository-documented `npm install` workflow or repair the Linux lock
  deliberately. `npm ci` currently reports EUSAGE: missing `webpack@5.111.1` and
  related entries, plus `enhanced-resolve` mismatch. This batch changes no lockfile.
- Preserve the fetched `origin/main` and production-release refs for the migration
  contract guard. Use Node 24 and run heavy checks sequentially to avoid contention.

No network policy, infrastructure or production change was made to solve these
blocks. They can be satisfied in an authorized CI/development environment without
any production data or rollout operation.

## Verification recovery — later on 2026-09-30

No production/code/contract changes were made during recovery. All eight batch
file hashes matched the previously delivered manifest before this documentation
addition. Recovery used official configured npm sources and the repository lock
in a new temporary install, still omitting unavailable SheetJS. The original
repository package.json and package-lock.json remain unchanged.

The first temporary install had drifted to Prisma/client 7.10.0 and
eslint-plugin-react-hooks 7.1.1. The recovered installation restores the lock's
Prisma/client 7.8.0 and React Hooks plugin 7.0.1 (Next remains 16.3.3). npm's
existing Linux peer-resolution gap adds 34 lock entries and changes only two
existing versions in the temporary lock: enhanced-resolve 5.20.1 → 5.26.0 and
tapable 2.3.2 → 2.3.3. Its sole missing original package entry is xlsx. This is
lock-based recovery, not a claim of byte-identical complete dependency parity.

- **Recovered full lint:** `npm run lint` exits **0**, **0 errors / 24 warnings**.
  No source edits were needed. This supersedes the first temporary setup's
  40-error lint result; it does not require calling those errors preexisting.
- **Recovered focused tests:** the same seven-file command passes **138 tests**,
  zero failed/skipped, using the restored dependency versions.
- **Prisma still blocked:** normal `prisma generate` with 7.8.0 receives **403**
  for the official checksum at
  `https://binaries.prisma.sh/all_commits/3c6e192761c0362d496ed980de936e2f3cebcd3a/debian-openssl-3.0.x/schema-engine.gz.sha256`.
  No checksum suppression, alternate mirror or credential workaround was used.
- **SheetJS still unavailable:** the configured xlsx 0.20.3 tarball has no local
  npm cache entry. Its locked source is the cdn.sheetjs.com URL above; expected
  integrity is `sha512-oLDq3jw7AcLqKWH2AhCpVTZl8mf6X2YReP+Neh0SJUzV/BdZYjth94tG5toiMB1PPrYtxOCfaoUCkvtuH+3AJA==`.
  No alternate xlsx package/version was substituted.
- **Database still unavailable:** Docker lists no local images, and no postgres,
  initdb, pg_ctl or psql executable is available. No repeated blocked pull or
  alternative registry was attempted during recovery.
- **Typecheck, full root suite, build and browser/DB gates were not retried**:
  generated Prisma, SheetJS, the database and/or build fonts remain absent, so
  these dependent checks have no meaningful recovered setup yet. Their earlier
  results remain failed/incomplete, not current green gates.

**Required user/environment-owner action:** provide an authorized verification
environment with the existing SheetJS tarball, matching Prisma 7.8 engine and
checksum, official PostgreSQL 18 image, and configured Google Fonts assets,
either through permitted downloads or trusted prepopulated caches. Enable the
exact official hosts listed above only if the owner approves that environment
change; this session made no security/network/account changes. No production
credentials or production database are needed. Then rerun the repository's
supported install/generate/fresh-PG18/RLS/ACC1 recipe and sequential full gates.
Do not repair product code merely to bypass these setup failures.

Safe next work without those setup changes is limited to local read-only design
and reproduction/unit fixtures for recent-label isolation or invoice-grain AR
reconciliation. No second feature batch was started. The first batch remains
local and uncommitted, with no pushes or deployment.

## Resolve-all-blocks follow-up — 2026-09-30

The owner explicitly authorized bounded local setup and necessary lock repair.
The retained checkout and first-batch source are unchanged. Rechecking the four
previously failing services now reports **`Tunnel connection failed: 403
Forbidden`**, while `https://registry.npmjs.org/prisma/7.8.0` returns HTTP 200.
These are proxy CONNECT rejections, not evidence of missing upstream artifacts.
No proxy/security settings, alternate routes, credential grants or registry
mirrors were changed or used to bypass them.

**Resolved: dependency-lock EUSAGE.** In an isolated directory, the original full
package.json/lock (including the exact SheetJS entry) were processed with:

`npm install --package-lock-only --ignore-scripts --no-audit --no-fund --cache /tmp/haulspan-npm-cache`

The reviewed repair is now in repository `package-lock.json`. It adds 34 entries
in the webpack dependency closure required by existing `@sentry/webpack-plugin`.
Webpack 5.111.1 requires enhanced-resolve ^5.25.0; selected enhanced-resolve
5.26.0 requires tapable ^2.3.3. Thus the two existing version changes are
5.20.1 → 5.26.0 and 2.3.2 → 2.3.3. No package is removed. All new sources are
registry.npmjs.org; root dependency declarations and SheetJS source/integrity are
identical. The patch also records npm's required dev/devOptional classification.
An independent reviewer caught removal of 43 unrelated native `libc` selectors;
all 43 original selectors and their ordering were preserved before adoption.
The final lock diff is 546 added / 132 removed lines, with no package.json change.

**Validation:**

- `npm ci --prefix /tmp/haulspan-full-lock --dry-run --ignore-scripts --no-audit --no-fund --offline --cache /tmp/haulspan-npm-cache`: **exit 0**, install plan for **983 packages**, no EUSAGE. This validates the lock; it does **not** download or install missing artifacts.
- `git diff --check`: **pass**. The combined archive patch is reverse-apply checked against the working tree.
- Last executable gates remain **full lint 0 errors / 24 warnings**, **138 focused tests passing**. Source and installed test-tool versions did not change in this follow-up, so those checks were not repeated solely for lock metadata.
- No full typecheck/test/build/DB/browser gate was retried: required artifacts remain inaccessible and no database exists. Previous partial results are retained, not replaced with a success claim.

**Specific external action required:** the environment owner must approve and
provide outbound HTTPS CONNECT access (or trusted preloaded artifacts) for:

1. `cdn.sheetjs.com` — the locked xlsx 0.20.3 tarball and integrity above.
2. `binaries.prisma.sh` — Prisma 7.8's matching Linux schema engine and checksum.
3. `registry-1.docker.io` — the official PostgreSQL 18 image; normal Docker auth/layer endpoints may also require approval when identified. No registry credentials or production database are requested.
4. `fonts.googleapis.com` and `fonts.gstatic.com` — the configured build fonts.

Target: this disposable BillingClerk execution environment's egress policy or
artifact cache, not production or account-wide configuration. Consequence:
allows the existing dependency/image/font downloads so local generation,
PG18/RLS/ACC1 setup and full gates can proceed. This security-sensitive action
is outside the current authorization floor and was **not performed**. Once
provided, install the now-repaired full lock, generate Prisma, create fresh
PG18, apply CI grants and ACC1 activation, then run tsc, lint, full tests, build
and browser journeys sequentially. No push, publication, deployment or
production operation is authorized or performed.

## Published network policy / fresh-task handoff — 12:27 UTC

Parent reports that the saved BillingClerk cloud environment allowlist was
published at 12:26 UTC, including Prisma, Google Fonts, SheetJS and official
Docker artifact hosts. At **2026-09-30T12:27:33.022689+00:00**, this retained
executor still receives `Tunnel connection failed: 403 Forbidden` for
cdn.sheetjs.com, binaries.prisma.sh, registry-1.docker.io, auth.docker.io,
fonts.googleapis.com and fonts.gstatic.com. The npm Registry control returns
HTTP 200. Thus the published configuration has not produced usable access in
this executor; do not interpret publication alone as download verification.

No dependent gate was retried and no network protection was changed. Resume in
a **fresh task created from the updated saved BillingClerk environment**. Import
the latest Library archive (same Library identity as earlier versions), read
FRESH_TASK.md, and apply changes.patch to the exact baseline. The archive carries
all nine changed/new files through the patch, hashes, logs and this report; it
does not require access to this executor's /tmp dependency installations.


## Offline second batch: page-only persistent history

Confirmed browser-storage exposure: command history persisted entity names and IDs
under the global compatibility key across account/company transitions. Persist only
canonical static page paths and labels, sanitize legacy values on read/write, and
label the section "Recent pages". No identity endpoint or tenant request semantics
changed. Cleanup is lazy/best-effort; denied writes can leave old bytes, but sanitized
reads never return them. Entity search/navigation still works. Independent review
found no blocker and separately probed malformed/spoofed inputs.

Other leads remain investigations, not claimed fixes: shared-cookie active-org
intent needs a real two-tab regression and a request-bound workspace contract;
dashboard AR needs source/order/compensation fixtures across every AR consumer
before an invoice-grain change (the current operationalMoney fix already handles
split operational gross); workbook parse is synchronous with a 5MB input cap but
no worker deadline/output bound. Validate actual official SheetJS 0.20.3 with
compressed/large-sheet fixtures before introducing worker failure semantics.
Do not alter posted snapshots or installment schedules.

No denied network probes were retried. Full database/build/browser gates remain
blocked by missing official SheetJS, Prisma generation engines, PG18 artifacts and
fonts. See the updated Library archive verification.md for exact offline commands
and prior full-gate failure counts. Preserve its first-batch/ directory when resuming.


## Further bounded web fix: late cancellation

The shared requestJson helper preserved AbortError from fetch but not from
response.json() after headers arrived. Four new failing-before tests reproduce
this with real Response/ReadableStream objects, including the Trip route caller.
Both body-read catches now rethrow the original AbortError; existing JSON/HTTP
error handling is preserved. Independent review found no blocker. No AR, money,
URL-state or mobile code changed in this slice. Full browser/DB/build gates remain
blocked; see the updated Library verification report for commands and counts.
