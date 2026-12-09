# Session handoff — 2026-09-07 · Wave D shipped, domain cutover, closeout

Written at the end of the Claude Code session that built and deployed Wave D
(session `session_01LjZkU3qy5Q2w8vdfsrnvTQ`). Read this before touching
anything Wave D introduced; it is the memory the container did not keep.
Companion documents: `docs/QUICKMANAGE_SCORECARD_GAPS_2026-09-07.md` (§9 is the
row-by-row shipped status), `docs/QUICKMANAGE_IMPLEMENTATION_PLAN.md` (§6 Wave D
block, §8 RE-OPENED lines, §9 OQ defaults), `docs/DEFECT_LOG.md`
(`D-2026-0907-1…5`, Part 3 item 10), `CHANGELOG.md` (Unreleased — Wave D).

## 1. State of the world at hand-off

| Thing | State |
|---|---|
| `main` | `ab7eff3` — merges of #448 (Wave D), #449 (ops status), #450 (domain cutover closeout) |
| Production | Vercel project `billing-clerk` (team `clarityclaimai`); the #448 build was **Ready** and rebuilt with `RESEND_FROM`; #449/#450 rebuild from `main` automatically |
| Public origin | `https://haulspan.app` — owner moved `NEXT_PUBLIC_APP_URL`, `BETTER_AUTH_URL`, `APP_URL`, added the host to `BETTER_AUTH_TRUSTED_ORIGINS`, re-registered OAuth callbacks (2026-09-07 evening). Code fallback now `haulspan.app` (`src/lib/app-url.ts`, pinned by `src/brand/technical-contracts.test.ts`) |
| Old host `billing-clerk.vercel.app` | Still a Vercel alias, trusted origin only; no redirect configured yet |
| Email | `RESEND_FROM=Haulspan Command <notifications@haulspan.app>` set in Production; domain verified in Resend (SPF/DKIM per owner); DMARC not yet recorded |
| Cron | cron-job.org is the sole scheduler. `/api/cron/notifications` registered by the owner (`30 8 * * *` UTC). Registrar: `npm run ops:cron:register` (`scripts/cron/register-cron-jobs.mjs`, idempotent by URL; `--dry-run`, `--update`) |
| GitHub Actions | **Dead since 2026-08-24**: every run's jobs fail in ≈2 s with no logs (account billing / spending limit). Owner chose to leave it. PRs carry only Vercel's preview check. The local ritual is the gate |
| MCP | Every grant issued against the old host stopped validating at the cutover (`src/lib/mcp/authorize-hook.ts` binds token requests to `appBaseUrl()/api/mcp`). The claude.ai **Haulspan connector must be re-pointed to `https://www.haulspan.app/api/mcp` (the apex 308-redirects to www; MCP clients do not follow a POST redirect) and re-authorized** — still open at hand-off |

## 2. Owner decisions made in this session (verbatim intent, dated 2026-09-07)

1. *"Please resolve all gaps and reach the QM level TMS for car-haul industry"* — read as the three
   owner calls in scorecard §5: Fleet funded as a bet, PLAN §8 census triggers **overridden** (not
   met), every unanswered owner question takes its **shipping** default (OQ-1 in-app + digest,
   OQ-7 policy register, OQ-9 admin-only mirror, OQ-10 recovery stays off).
2. *"I give you full approval to perform all remaining items"* → merge + production deploy without
   a green CI (Actions is dead), local ritual as the gate.
3. *"resend done, cron job done. Github skipped"* → Actions billing deliberately not restored.
4. Domain cutover to `haulspan.app` executed by the owner; the brand-rollout gates "Domain
   ownership and cutover" and "Communications identity" are **closed** in
   `docs/HAULSPAN_BRAND_ROLLOUT.md` on that ruling (DMARC / deliverability evidence still owed).
5. `recon-agent` / `verify-agent` cron cadences stay **undeclared in source** on purpose: they
   pre-date Wave D and a declared-but-wrong cadence would page Sentry daily (see the registrar
   header). The registrar prints `SKIP` for them and never invents a schedule.

## 3. What shipped (commit → surface)

| Slice | Commit | Page / entry point |
|---|---|---|
| FLT-9 fleet workspace | `c30776a` | `/fleet`, `/fleet/truck/[id]`, `/fleet/trailer/[id]` |
| FLT-2′ work orders + ServiceType seed | `89f98a3` | `/fleet?tab=work-orders`, print sheet `/fleet/work-orders/[id]/print` |
| FLT-4′ preventive maintenance | `fab65e2` | unit Maintenance tab, Fleet strip, `/compliance` |
| Fuel ledger + mapped CSV import + MPG | `4601c7c` | `/fleet?tab=fuel` |
| FLT-5 per-unit economics (Unattributed bucket) | `7b6c4d6` | `/fleet/performance`, unit Performance tab |
| SAF-7 drug & alcohol register (admin-only, audited reads) | `63dd6f3` | `/safety/drug-alcohol` |
| Insurance policy register | `00928b6` | `/safety/insurance`, `/compliance` Expiring |
| Notification rules + dispatch + bell | `2ad976c` | Settings → Notifications; topbar bell; `/api/cron/notifications` |
| Escrow + fuel chargeback settlement sources | `7a15ead`, review fixes `398a316` | driver profile Escrow card; settlement preview |
| AR worklist bulk bar + aging export | `9753e9e` | `/billing` |
| KPI strips (single authority per number) | `bdad960` | claims, roadside, accidents, compliance, billing |
| IFTA quarterly **worksheet** (not a filing) | `6774431` | `/fleet?tab=ifta` |
| Driver onboarding wizard | `2a5e736` | Drivers rail → Onboard |
| Full-suite follow-ups (activity links, guard counts) | `1491f93` | — |
| cron-job.org registrar + lockstep test | `07949ef` | `npm run ops:cron:register` |
| Domain cutover closeout + PG18 test debt | `61b5923` (PR #450) | — |

Eight additive migrations `20260907120000` … `20260907190000`; one added column
(`Driver.fuelChargebackDefault`); `SettlementLine_kind_check` re-issued with
`escrow-contribution`, `escrow-release`, `fuel-chargeback`.

## 4. Invariants and patterns Wave D added (do not regress)

- **Single writers + lint guards.** New `NO_DIRECT_*_WRITE` selectors in `eslint.config.mjs` for
  WorkOrder, FuelTransaction, DrugAlcohol*, InsurancePolicy, Notification*, DriverEscrowAccount,
  IftaMileageEntry. Every per-file override block RE-LISTS every selector (F4 class); each
  writer has its own exemption block; `tests/eslint-*-write-guard.test.ts` and
  `*-single-writer.test.ts` prove it. `accident-single-writer.test.ts` now asserts the property
  (all arrays but one carry the ban) instead of a hardcoded count.
- **Settlement money.** `escrow-release` is an EARNING kind; `settlement-kinds.test.ts` asserts the
  sign at every layer (kinds → `computePayable` → statement builder → mobile contract). Finalize
  **re-derives** escrow balance/target under the Driver→Settlement lock and refuses stale sources
  (409 re-preview); fuel chargeback stamps are count-checked; void releases them
  (`src/app/api/settlements/finalize-sources.ts`). Mobile settlement wire is byte-identical.
- **Cache coherence (C-4).** Key roots: `fleetEconomicsKeyRoot`, `iftaKeyRoot`
  (`operational-analytics-keys.ts`), `escrowKeyRoot`, `fuelKeyRoot`, `claims/roadside/accidents/
  complianceExpiring` roots. Fuel mutations invalidate five roots in a pinned order
  (`fuel-invalidation.test.ts`). `invalidateSettlementCaches` also refreshes escrow + fuel.
- **Labelled proxies (C-31/C-52).** IFTA page says "worksheet, not a filing" (no tax rates,
  miles ENTERED never derived). D&A register labels itself a mirror until OQ-9 is answered.
  Per-unit economics pins an Unattributed bucket above the table.
- **Notification dispatch** claims deliveries with `createMany skipDuplicates` (one arbiter);
  in-app always, email only when `RESEND_FROM` exists; cron `monitorCron("notifications")`.
- **Lockstep tests** parse the newest migration defining each CHECK; vocabulary modules are
  ZERO-SERVER-IMPORT; client-safe role mirrors live beside each feature (`permissions.ts`).
- **Audit activity links**: every literal `entityType` must be mapped in
  `src/lib/audit-activity-source.ts` (repo-scan test).

## 5. Process lessons recorded this session

- `D-2026-0907-1/-2` (Critical, pre-merge, adversarial review): finalize trusted request-supplied
  escrow/chargeback amounts → re-derive under the lock. Every "source line" a finalize consumes
  now needs a stale-source case.
- `D-2026-0907-3/-4/-5`: guards that already existed stayed red because per-slice test runs were
  hand-picked. **Part 3 item 10:** run `npx vitest related <changed files>` plus the kit contract
  suites (`src/components/kit/*.test.ts`) and the eslint guard suites before committing.
- C-66 stands: the local gate was PostgreSQL 16, CI is 18. The two PG18 suites now behave: the
  cutover suite replays migrations in order and passes on 16; the factoring suite skips loudly
  off 18.

## 6. Environment recipe for a fresh cloud session

- `npm install --no-audit --no-fund` (`npm ci` fails). **Never commit `package-lock.json`** changes
  from that install.
- Local PostgreSQL: follow `.github/workflows/ci.yml` (postgres service, `rls_app` role, DB
  `billingclerk_test`, `prisma migrate deploy`). This session ran PG16 at `/tmp/pgdata-bc`, port
  5433. Start it **detached** — it was SIGKILLed twice mid-suite when started from a normal
  shell: `setsid nohup su postgres -c "pg_ctl -D <data> -o '-p 5433 -k /tmp' -l <log> start"`.
- Test env: `DATABASE_URL=postgresql://postgres@localhost:5433/billingclerk_test`
  `RLS_APP_DATABASE_URL=postgresql://rls_app:ci-rls-app-throwaway@localhost:5433/billingclerk_test`
  `TEST_DATABASE_URL=<same as DATABASE_URL>`; the acc1 cutover suite also wants
  `ACC1_DATABASE_URL`.
- Build: `NEXT_TELEMETRY_DISABLED=1 NODE_OPTIONS="--max-old-space-size=6144" npx next build`
  (≈8–10 min; run in the background, log to the scratchpad). tsc alone does not catch C-8
  bundle-boundary breaks.
- Migration parity: `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma`.
- **Egress policy blocks** `vercel.com`, `api.vercel.com`, `*.vercel.app`, `haulspan.app`,
  `api.cron-job.org`, `docs.cron-job.org`. No browser/Chrome tools exist in the cloud session.
  GitHub is reachable only through the GitHub MCP tools (no `gh`); the integration cannot read
  commit statuses (403), so a Vercel production deploy is observable only in the Vercel UI or via
  the owner. The Haulspan MCP connector does reach production (proves the app is up, not which build).
- Repo conventions that bit: LOC ceiling 600 (`npm run check:loc`; the ratchet counts test files);
  `.claude/` stop hook demands committed + pushed work; wave PRs merge with **merge commits**
  (docs cite branch hashes); commit trailers `Co-Authored-By` + `Claude-Session`; no model names
  in commits/code.

## 7. Open items (owner unless noted)

1. **Re-authorize MCP clients** at `https://www.haulspan.app/api/mcp` (the apex 308-redirects to www; MCP clients do not follow a POST redirect) (claude.ai Haulspan connector first).
2. Confirm the first digest: cron-job.org run of `/api/cron/notifications` at 08:30 UTC 2026-09-08
   should be 200 with a JSON body (`{ok, orgs, claimed, errors}`).
3. Product decisions the wave shipped defaults for: OQ-9 (D&A authority → drop the "mirror"
   label: copy in `src/components/safety/drug-alcohol-section.tsx`), escrow refund window before
   the first termination release, one real PreTrip from the native app (odometer stream).
4. Adoption census: scorecard §8 SQL against Neon prod; record in §3.6; only then call Wave D done.
5. Optional: Vercel domain redirect old → new; later drop the old host from
   `BETTER_AUTH_TRUSTED_ORIGINS`; DMARC record + a deliverability test for the sender.
6. GitHub Actions billing (owner decision to skip). Until restored, every PR's proof is the local
   ritual; say so in each PR description.
7. Engineering follow-ups: `recon-agent`/`verify-agent` cadence remains owner-known only;
   `src/brand/public-name-guard.test.ts` allowlist still names the sandbox sender fallback in
   `email.ts` (compatibility-gated, intentional).

## 8. Where the secrets live (names only, never values)

Vercel `billing-clerk` Production env: `RESEND_API_KEY`, `RESEND_FROM`, `CRON_JOB_KEY`,
`NEXT_PUBLIC_APP_URL`, `BETTER_AUTH_URL`, `APP_URL`, `BETTER_AUTH_TRUSTED_ORIGINS`,
`MIGRATE_DATABASE_URL` (build-time migrate deploy). cron-job.org: account API key (Settings →
API) is used only by the registrar, job titles `haulspan:<route>`. Resend: domain `haulspan.app`.
Google Cloud: login OAuth client, Gmail OAuth client + Pub/Sub push, callbacks on the new host.
