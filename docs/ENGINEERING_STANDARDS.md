# Engineering standards for the Haulspan Command repository

This is the anti-vibe-code contract. It's short on purpose. Every contributor
(human or agent) follows it; CI + reviews enforce the parts that can be automated.

## The non-negotiables

1. **Money is integer cents. Always.** Never `Float`, never a JS number of dollars
   in storage or compute. The ONLY source of settlement/format truth is
   `src/lib/money.ts`. Format with `formatUSD` at the render edge only. Never sum
   formatted strings; never re-implement rounding inline.

2. **Date-day math has one authority.** `src/lib/date-utils.ts` (`dayNumberUTC`,
   `daysUntilDue`, `calculateDueDate`). NEVER re-implement "what day is it /
   how many days until X" inline — import it. Three duplicate `dayNumberUTC`
   copies caused a real predicate-drift bug; they're now consolidated. Keep it
   that way.

3. **Every tenant table is RLS-isolated.** New model with an `orgId` → it MUST
   get the `tenant_isolation` policy + FORCE RLS in its migration, and all reads
   run inside `withOrg(orgId, tx)`. `src/lib/rls-coverage.test.ts` fails the
   build if you forget. Do not bypass with `db push` against prod.

4. **Types flow end to end.** Prisma schema → generated types → API → hooks →
   UI. A schema change that breaks a consumer must fail `tsc`, not prod. Don't
   paper over it with `any` (see Limits).

## Architecture (where code goes)

- `src/lib/**` — logic, pure where possible, unit-tested. Money/date/settlement/
  customer/invoice rules live here, NOT in components or routes.
- `src/app/api/**/route.ts` — thin HTTP boundary: auth/role gate → parse → call
  a `lib` function inside `withOrg` → return. No business logic sprawl in routes.
- `src/lib/hooks/**` — TanStack Query data layer (one place `res.ok` is enforced).
- `src/components/**` — presentation. Ant Design 6 is the desktop widget
  substrate; the shared `src/components/kit/data-table/` adapter owns Ant Table
  sorting, filtering, selection, mobile cards, persistence, and export. Recharts
  remains the chart engine (locked stack — don't introduce another grid/chart
  library). TMA, print render trees, and the email editor use explicitly local
  native controls so Ant is not pulled into those isolated surfaces.
- `src/app/**/page.tsx` — route shells; keep thin, push logic down.

## Database / migrations

- **Start each release's database gate on a fresh disposable database.** Some run-scoped money fixtures deliberately retain evidence. Reusing their database across full suites changes global PostgreSQL statistics and can change planner-test results. Preserve failed databases for diagnosis; create the next gate database with migrations, CI role grants, and the same activation recipe. Never weaken a planner assertion to accommodate accumulated fixtures.

- **Every disposable gate database runs PRODUCTION'S PostgreSQL MAJOR (C-66):** Neon
  prod is PostgreSQL 18 (`select version()`, measured 2026-08-30), so every docker
  recipe — the db-suite container, the e2e container (`README.md`), CI's `services.
  postgres` image, any plan/runbook snippet — pins `postgres:18-alpine` (`postgres:18`
  in CI). A gate on another major silently changes what a test MEANS: a DELETE refused
  by an `ON DELETE RESTRICT` FK raises SQLSTATE 23503 on PG 16 but 23001 on PG 18
  (`D-2026-0830-1`), so an assertion green on PG 16 was red on the prod fork. When
  Neon's major changes, change every pin in the same PR and re-measure
  `src/lib/prisma-errors.ts`'s SQLSTATE lists.
- **Contract a column/table (DROP) in TWO releases, never one (C-65):** the
  promoted OLD client still selects every scalar by name during the build
  window, so a same-release DROP 500s every read. Release N: `@ignore` /
  `@@ignore`, no migration. Release N+1 (a later PR): the DROP, removing the
  `@ignore`/`@@ignore` and the retired model/field in the SAME PR as the
  migration (release N's client is already what's promoted, so this changes
  nothing a live build depends on). **Release N+1 may not MERGE until
  release N is PROMOTED TO PRODUCTION (the release branch), not merely
  merged to `main`** — main can run ahead of the release branch between a
  merge and a promotion, and the whole point is that the client actually
  serving requests has already stopped selecting the target.
  `src/lib/migration-contract-window.test.ts` enforces this by checking BOTH
  `origin/main` and the production deploy branch. P3009 recovery: fix data,
  `migrate resolve --rolled-back`, redeploy.
- **A source-of-truth cutover gate lives in the database and moves forward only
  (C-65):** process environment is deployment-local and cannot coordinate an old
  production bundle, a promoted bundle, and previews sharing one database. Keep the
  new writer disabled in shared data, reconcile under locks, drain the old writer,
  then activate through a database-enforced monotonic transition. Once activated,
  the minimum rollback build is one that understands the new authority; never
  disable the gate or return to an old cache-authoritative bundle.
- Under `prisma migrate deploy`, a `RAISE` inside a `BEGIN`/`COMMIT` migration does NOT
  surface its message in the build log (the connection is left in an aborted
  transaction, and the only logged line is `current transaction is aborted…` with
  `_prisma_migrations.logs` empty) — on-call must run the guard's `EXISTS` checks by
  hand or `psql -f` the migration as the owner role to see which guard tripped
  (measured 2026-08-29, PR #436).

## Limits (soft ceilings — split before exceeding)

- **No file over ~600 LOC.** Approaching it means split before adding more
  (lift a sub-component, extract a hook). The Ant migration paid down the
  dispatch-board, billing-columns, customers, and reports-page offenders;
  remaining historical pins are explicit in `scripts/check-loc.mjs` and may
  only shrink.
- **No new `any`.** 46 pre-existing (page.tsx-derived components) are debt to
  pay down when touched. New code is fully typed.
- **No logic duplicated across files.** If two places need the same rule, it goes
  in `lib` and both import it (the money/date pattern).

## The per-change ritual (what "done" means)

Every feature/fix, in order:
1. **Analyze first** — read the real code + map the touched layer before writing.
2. Build it in the right layer (lib → API → hook → component).
3. **Validate locally:** `npx tsc --noEmit` (0) → `npm run lint` (0 errors — it is
   a CI HARD GATE, not optional) → `npm test` (green) → `npx next build` (succeeds)
   → **measure the LIVE DB** to confirm behavior (don't theorize from source —
   observe the running system).
   **Touched `apps/mobile/**`? Run `npm run gate:mobile` as well** (mobile typecheck
   → mobile lint → mobile LOC ceiling → mobile vitest + the `scripts/*.test.mjs`
   release guards). Root `npm test` does NOT cover the mobile app: the root vitest
   `include` is `src/**` + `tests/**`, which does not match `apps/mobile/src`. That
   gap is why three release-guard pins drifted and the mobile suite stayed red from
   #355 to #357 with every root-level check green. Run it unsandboxed — several
   release guards spawn Hermes and inspect process descendants, and a sandbox denies
   that with `IOS_RELEASE_SUBPROCESS_TERMINATION` regardless of correctness.
4. **Adversarial review** for anything touching money, concurrency, auth, or a
   migration: run a multi-dimension review (Workflow, or `/review` with the ecc
   reviewers) and fix confirmed findings before merge. This caught a HIGH
   double-invoice race that unit tests missed.
5. **Check against the defect-log classes** (`docs/DEFECT_LOG.md` Part 1): does this
   change touch any recurring class (DB-semantics C-1, display-only-guard C-2,
   z-ladder C-3, cache-coherence C-4, money-boundary C-5, isolation C-6,
   idempotency C-7)? Apply that class's review lens.
6. Commit → PR → merge → deploy → **self-smoke the real USER JOURNEY on the deployed
   build** (not just the diff — drive the actual flow: click the buttons, or curl the
   real endpoints / exercise the real DB through the real path) → **hunt same-class
   bugs** across the whole feature, not only the changed lines. A gate that only
   verifies the diff lets pre-existing bugs upstream/downstream survive — the owner
   should not be the first integration test. After merging, gate the MERGED tree
   (`tsc --noEmit` + `npm test` on `origin/main`) before fast-forwarding the release
   branch — two PRs green on their own bases can be red together (C-33, `D-2026-0829-5`).
7. **On any new bug found: append it to `docs/DEFECT_LOG.md`** with a "why didn't our
   process catch this?" line; if its class has now bitten 2+ times, promote a standing
   prevention. This is how the process fine-tunes itself.
   One phase at a time; the next doesn't start until the current is confirmed.

**Scope-of-spec check:** when a spec says "warn"/"flag"/"show", ask the owner
*warn-vs-enforce* before shipping the smallest interpretation — a display-only guard
mistaken for a real one is defect class C-2.

## CI (the automated gate — `.github/workflows/ci.yml`)

Runs on every PR + push to `main` **and to `release/**`**: prisma generate → **lint
(hard gate, 0 errors)** → **LOC ceiling (ratchet, hard gate)** → **tsc** → **vitest**
→ **dependency audit (moderate or higher, hard gate)** → **next build**. Web jobs
use Node 24, matching production. The browser job retains one diagnostic retry,
but `failOnFlakyTests` makes a passed retry fail the gate and retain its artifacts.
Its build, database and object storage are isolated, so it runs alongside the
web/mobile jobs; all jobs must pass before production promotion.
A red CI blocks merge. Because `lint` is a hard gate, run
`npm run lint` locally before pushing (a JSX apostrophe →
`react/no-unescaped-entities` will red CI even when tsc/vitest/build are green).

A separate `mobile` job runs `apps/mobile`'s own typecheck → lint → LOC ceiling →
`npm test` (vitest **plus** the `scripts/*.test.mjs` release guards) → `bundle:ios`.
`npm run gate:mobile` runs that same guard set locally; the one step it does not run
is `bundle:ios`, which is CI-only — and with Actions billing-blocked, that means
nothing runs `bundle:ios` at all today. Bundle before you ship if you touched Metro
config, imports, or assets.
**The branch list is load-bearing, not boilerplate:** mobile ships from a release
branch and merging that branch IS the production deploy, so every merged mobile PR
targets `release/**`. While the workflow triggered on `main` only, this job could not
fire for any of them — which is how the mobile suite ran red from #355 to #357
unnoticed. A stacked PR based on another `agent/**` branch still fires nothing;
that case is covered by the local command until it is retargeted.

**The build path has its own gate.** CI and a local command are both skippable by the
one workflow that actually produces a binary, so `apps/mobile/package.json` carries an
`eas-build-post-install` hook: typecheck → LOC ceiling → `verify:ios:pins` (the
reviewed-network contract, the source-provenance digest and the signing policy — the
three pins that drifted). A red pin now fails the EAS build itself. The
process-descendant guards stay out of that hook on purpose: they inspect process trees
and would be flaky on someone else's builder, and a flaky gate is a disabled gate.

### LOC ceiling ratchet (`npm run check:loc`, `scripts/check-loc.mjs`)

Enforces the "no file over ~600 LOC" limit above as a CI gate, without failing on
today's pre-existing debt. It scans every `git ls-files`-tracked `src/**/*.ts(x)`
file (never node_modules/build output — generated code doesn't count), and:

- A file over `MAX_LOC` (600) that isn't in the script's `ALLOWLIST` fails the build.
  This is how a *new* violation gets caught.
- Legacy offenders are pinned in `ALLOWLIST` at their measured current size. An
  allowlisted file may **shrink** freely; it must never **grow** past its pin —
  growing a legacy offender is treated exactly like introducing a new one.
- When an allowlisted file shrinks to `MAX_LOC` or below, the check fails until its
  entry is removed from `ALLOWLIST` — the ratchet only ever tightens, so a file that
  paid down its debt can't quietly grow back to its old size unnoticed.

Run `npm run check:loc` locally before pushing if you've touched a file anywhere
near the ceiling. Failure output names the file, its line count, the limit, and
points back to this section — the fix is always to split the file, never to raise
`MAX_LOC` or pad the allowlist for new code.

**Defect immune system:** `docs/DEFECT_LOG.md` logs every bug, its class, and the
standing prevention that now guards against it. It is part of the ritual (steps 5 + 7
above): check changes against known classes, and append every new bug so the same
class gets progressively harder to reintroduce.

## Tooling to reach for

- `/review` — ecc reviewers (typescript, security, silent-failure, database).
- A multi-dimension adversarial **Workflow** — for money/concurrency/auth/migrations.
- `/investigate` — for bugs; **measure the live system before theorizing**.
- `/qa` — for "does this actually work" behavioral checks.
- The browse skill (headed) — to dogfood/verify a deployed screen.

If a change can't satisfy this contract, the change is wrong, not the contract.
