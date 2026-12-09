# Codex Handoff — 2026-08-27

State transfer from the Claude (Fable 5) coordinator session covering 2026-08-25 → 2026-08-27:
the Trip UAT / geometry / spacing program close-out plus one production DB maintenance
operation. Read this top-to-bottom before acting; every claim below was live-measured,
not inferred.

## 1. Where the tree and prod stand

- `main` = `origin/main` = `8d10872c` — clean, nothing uncommitted (except this handoff).
- Production is deployed from `release/mobile-pti-push-20260812`, **not** main. `8d10872c`
  is live prod (sha-verified READY via the Vercel v6 deployments API). Merging/pushing to
  the release branch IS the deploy; migrations run at build time. Always resolve
  `link.productionBranch` from the Vercel API instead of assuming — it has changed before.
- Gates at head: tsc 0 errors, eslint 0 errors (1 pre-existing tracked warning),
  8,232 tests passing, `npm run build` exit 0.
- GitHub Actions is billing-blocked; red/green CI means nothing. Local gates are the truth.

## 2. Trip experience program — CLOSED (build side)

Full history: `docs/DEFECT_LOG.md` (classes C-57…C-63), evidence at
`~/Downloads/Haulspan-Trip-UAT-2026-08-25/` (REPORT.md + `evidence/geometry-audit-2026-08-25.md`).

Shipped and live-verified across the two waves (final chain
`66c3d049 → … → 8b92fe04 → e3fb2950 → d545146e → 8d10872c`, both post-deploy
JS-ruler passes 6/6):

1. UAT fix wave (12/12 live smoke) — policy CRUD UI, manual pay at closeout,
   fail-closed vocabulary, Edit label.
2. Geometry wave — `.haulspan-page-frame` adopted on /trips (was the only frameless
   AppShell page), kit Card `px-6` default restored (deleted by `52f36fe7` with green CI),
   type floor 11px, financial-tab rail alignment, L batch.
3. Spacing decouple — Tailwind v4 `--spacing: 4px`, role tokens in px
   (card 24 = antd `bodyPadding`, gutter 32, page-y 40), `--leading-3..10` pinned at rem
   (v4 derives `leading-*` from `--spacing`; pinning without this silently shrinks
   line-height at 125 call sites), `--radius: 10px`. Root font stays 17px — type untouched,
   proven live.
4. `?trip=TRIP-000002` deep-link — `parseTripIdentifier` + `tripIdentifierWhere`,
   org-scoped on both branches, cross-org isolation proven on live PG (C-63).

Standing guards (do not weaken; each was falsified-then-restored as proof):
- `src/components/kit/runtime-boundaries.test.ts` — property-based: every `<AppShell`
  mount (18 files) must carry the page frame; 5-entry documented exemption list.
- `src/components/kit/primitives-contract.test.ts` — Card root must include `px-6`.
- `src/theme/geometry.test.ts` — every `--spacing*` integer px on the 4px grid, every
  `--text-*`/`--leading-*` stays rem, cross-checks `--spacing-card` vs antd Card token.
- `src/components/trips/trip-financial-rail.test.ts` — inset asserted from rendered markup.
- `trip-drawer-styles.test.ts` — shared modal safe-area object across all three Trip dialogs.

## 3. Remaining action items

### Owner-only (physical iPhone; nobody can pre-empt these)
1. Driver ack/start journey
2. Custody inspections + signing
3. On-device COD collection
4. Photo sync (C-47) — fix `fa38a066` is merged but needs an **EAS build of 2608.19.4 on
   the device**; presigned direct-to-R2 PUT remains the permanent fix, unbuilt
5. Workspace switcher
6. TMA-in-Telegram
7. Closeout → pay confirm

### Parked decisions (dormant until the owner speaks; do NOT ship unilaterally)
- LifecycleDialog opens at antd default `top: 100`, not centered. Adding `centered` is a
  placement change — owner call.
- Trip mutation routes accept `id` only (deep-link *reads* accept id or TRIP-code). Deliberate.
- Six viewport-fit rem clamps in dialogs/drawers over-reserve ≤2px (the only root-coupled
  spacing left; invisible to `geometry.test.ts`, which reads globals.css only). Documented
  harmless.
- `--spacing-section` is a dead token.

### Open in adjacent programs (context, not Trip scope)
- Agent Inbox rebuild: 5-point fix slice PROPOSED, awaiting owner go. Honest gap: producers
  are predicates, no judgment layer.
- Numeoization Phase 1 color contract: COMPLETE but UNMERGED on
  `design/phase1-color-contract`; TODO 0 is the photo round above, not this merge.
- Billing audit: Aug bank statement, ACV $500 STRONG candidate, dup-Customer merges,
  drought alarm.
- Resend: `RESEND_FROM` + domain still unset.
- `main` carries a dead Mistral OCR path — a deploy landmine if anyone re-activates it.
  Provider truth (measured 2026-08-19): OpenRouter/gemini-3-flash = all OCR/parse;
  Bedrock = recon money path + classifiers. Deleting `BEDROCK_*` kills extraction.

## 4. DB maintenance performed 2026-08-25 (owner-approved)

Hard-deleted test load `00402845` (`cmsrrcdom000304kybzlxtp1m`, org_default,
$600.00 gross / $180.00 driver pay, **unpaid, uninvoiced** — the owner's "$0 test"
description was wrong; the money guard caught it and the owner explicitly re-approved
knowing the amounts). One atomic plpgsql DO block; post-delete verification
`load=0 fin=0 order=0 veh=0 comp=0`. Full pre-delete row dump:
`~/Downloads/Haulspan-DB-Backups/load-00402845-deleted-2026-08-25.json` (Neon PITR also covers it).

Reusable knowledge from that operation:

- **Canonical delete order for a Load + P6 mirrors** lives in
  `tests/helpers/p6-cleanup.ts` (`deleteLoadsWithP6Mirrors`). For a *complete* prod
  delete the RESTRICT blockers are, leaf-first: `StopExperienceFeedback`,
  `LoadInspection` (photos/damage/tokens cascade), `LoadCompensation`,
  `OrderFinancials`, `Vehicle` (by orderId), then `Load`, then the `Order` mirror.
  Trip-linked loads (`TripLoad`/`TripCompensationLoad`/`VehicleMovement`/`TripStop`)
  must be unassigned in the app first — refuse SQL surgery there.
- Loose scalar refs with no FK to null out afterwards: `IngestionJob.loadId`,
  `InboxItem.loadId`, `NeedsAttentionItemArchive.loadId`. `SettlementLine.loadId`
  existing = STOP, do not delete the load.
- Guards worth copying: assert exact inspected amounts before deleting, refuse
  sibling loads on a shared Order, refuse settlement/trip references.

## 5. Infra findings (supersede older notes)

- **neonctl auth is ALIVE again on this machine** (browser OAuth completed 2026-08-25;
  the "dead, 60s timeout" note from the geometry checkpoint is stale). Non-interactive
  calls need `--org-id org-withered-shape-54233153`; connection string needs
  `--project-id winter-thunder-86883063 --role-name neondb_owner --database-name neondb`.
- **`neondb_owner` has BYPASSRLS.** FORCE RLS never filters it. Consequence: a per-org
  `set_config('app.current_org', …)` probe loop sees the SAME row once per org — it
  reported "load exists in 32 different orgs" for one physical row. Query globally and
  count physical rows; never trust per-org RLS probes under this role.
- Read-only psql to Neon ran fine sandboxed that day; the write needed the sandbox off
  (multi-label subdomain DNS). `vercel env pull` returns `[SENSITIVE]` for the DB URL —
  useless; neonctl is the route.
- Deploy verification recipe: poll
  `api.vercel.com/v6/deployments?app=billing-clerk&target=production&teamSlug=clarityclaimai`
  with the CLI token from `~/Library/Application Support/com.vercel.cli/auth.json`, match
  `meta.githubCommitSha`. `vercel ls` table parsing is fragile; `vercel inspect` omits the sha.

## 6. Method learnings worth keeping

- The ruler decides, not grep: opus adversarial verification killed ~2/3 of raw
  class-string "violations" (conventions, unmeasurable insets, deliberate constants).
  Written into C-62's prevention.
- Existence-asserting contract tests are worthless — the 102-line Card subcomponent
  deletion passed CI green. Guards must assert the *property* (geometry, rendered inset),
  not that a symbol exists.
- Tailwind v4: `leading-*` derives from `--spacing`. Any future spacing-token change must
  re-check type metrics live (root px, `text-sm`, `leading-5`).
- Fresh worktrees need a real `npm ci`; symlinked node_modules panics Turbopack.
- Subagent stalls recover with: "announcing a next step IS the signal to do it now; no
  turn-endings before the final report."
- Repo ritual is non-negotiable: engineering standards + DEFECT_LOG class check on every
  change; new bugs get appended with a "why didn't our process catch this?" line.

## 7. Contracts binding any coordinator (unchanged, enforced)

- Money = integer cents via `src/lib/money.ts`; day-math via `date-utils.ts`; RLS on every
  tenant table; thin routes; no file >~600 LOC; no new `any`.
- Adversarial review panels only on money/auth/tenancy/concurrency/migration slices; UI
  ships on local gates.
- No `prisma db push` against prod. Force-push is harness-gated regardless of approval.
- Ship.Cars account is read-only. Never write non-pilot orgs without explicit owner
  approval (the load deletion above had it, per-item).
- Mobile `apps/mobile/**` work is deferred; Haulspan naming rules per
  `docs/HAULSPAN_BRAND_ROLLOUT.md`.
