# Full-Codebase Phased Audit Plan

**Status: QUEUED — #1 priority item once current implementations and product
enhancements are complete.** (Owner decision 2026-07-08.)

Trigger to start: owner says "run phase 1". Each phase needs explicit owner
go-ahead; each phase ends with PR(s) the owner merges.

The **UAT track** (headed-browser end-to-end, section below) has its own,
earlier timing and its own triggers ("run UAT" / "run UAT core") — it does not
wait for the code phases.

---

## Why this audit

- `docs/DEFECT_LOG.md` (68 commits, 10 recurring classes) proves every past fix
  was **call-site-local** — no class has ever been swept across the whole repo
  (see the pending C-3 entry: 3 z-ladder fixes each patched one component,
  shared primitives stayed broken). This audit = one systematic sweep of every
  class across the entire codebase.
- System is in production with real money: ~1,400 loads, ~$580k tracked Paid,
  live settlements, drivers on TMA. Unaudited code = risk on real dollars.
- `/code-review ultra` cannot do this — it is diff-scoped. Whole-repo audit
  requires workflow orchestration (multi-agent fan-out per phase).

Repo snapshot at planning time (2026-07-08): 458 source files, ~74k LOC in
`src/` + `prisma/`. **Manifests are computed fresh at execution time** — these
numbers will drift.

## Approach: targeted phase-by-phase, not one-shot

Chosen over a single full-repo pass because:

1. **Focused agents find more.** A finder with a narrow lens and concrete
   few-shot examples beats "read 3k lines, find anything".
2. **Findings compound.** Phase 1 patterns sharpen phase 2–4 prompts; fixes
   land between phases so later phases never audit doomed code.
3. **Verification budget dominates.** Small, high-signal finding pools per
   phase keep the adversarial-verify spend effective.

Union of the 5 phases = complete repo, minus **stated** exclusions (below).
Phase 5's manifest is computed as `git ls-files` minus phases 1–4 manifests —
the no-silent-gaps guarantee.

## Coverage map

| Area | Files (approx) | Phase |
|---|---|---|
| `src/lib` (money, RLS, QBO, bot, email, PDF) | 213 | 1, 2, 3 by lens; leftovers → 5 |
| `src/app` (routes, pages) | 113 | 2 (server enforcement), 4 (pages) |
| `src/components` | 110 | 4 |
| `prisma/` (schema + migrations) | 22 | 3 |
| `scripts/` (prod-DB backfill/ops) | 34 | 3 (triage sub-step) |
| `e2e/` | 29 | 5 (coverage lens) |
| `db/rls_app_grants.sql` | 1 | 2 (pinned explicitly — RLS grants) |
| `src/proxy.ts`, `instrumentation*.ts` | 3 | 2 (middleware = auth surface) |
| Config (`next.config.ts`, `vercel.json`, `eslint.config.mjs`, `package.json`, …) | ~10 | 5 |
| `.agents/` | 302 | **excluded** — harness config, not app code |
| `public/`, `docs/` | 36 | **excluded** (secrets-scan on `public/` only) |

## Defect-log integration (backbone)

- **Classes = finder lenses.** C-1…C-10 mapped to phases (table below). Finder
  prompts embed **actual census rows as few-shot examples** (e.g. inverted
  marginPercent split, $0 bot booking, form-truncation), not just class names.
- **Counts = verify-budget priors.** C-2 7×, C-4 7×, C-5 6×, C-6 5× → deepest
  verification where history shows density.
- **Guard debt = deliverable.** Part 3 open TODOs get built and proven in
  phase 5 (plant a violation, confirm the guard fires):
  1. ESLint rule / test: no portaled `*Content` with bare `z-50` (C-3)
  2. ESLint rule: flag `{ not: … }` / `{ notIn: … }` on known-nullable Prisma fields (C-1)
  3. Test category: warning/status features need a server-side enforcement test (C-2)
  4. Wire Part 1 lenses into `ENGINEERING_STANDARDS.md` per-change ritual
- **Findings feed back.** Every confirmed bug → census row with class tag +
  "why didn't our process catch this?" line. Unclassed pattern twice → mint C-11.

| Phase | Classes |
|---|---|
| 1 Money | C-5 silent money coercion, C-7 fabricated-success (paid-without-money) |
| 2 Auth/RLS | C-2 display-only guard, C-6 cross-tenant IDOR |
| 3 DB/concurrency | C-1 query semantics, C-7 non-idempotent side effects |
| 4 Client | C-3 z-ladder, C-4 cache coherence, C-8 bundle boundary, C-10 Radix Escape |
| 5 Sweep | C-9 parse-mode injection (bot), unclassed, everything else |

---

## Phase 1 — Money (highest stakes)

- **Scope** (~50–60 files): every `money.ts` call site, settlement compute,
  margin/deduction logic, report aggregation (Phase C2 groupBy/sum), invoice
  totals, QBO amount mapping, bot rate ingestion.
- **Lenses**: raw arithmetic bypassing `money.ts`; `||0` / `parseFloat`
  swallows at trust boundaries (forms, OCR, bot, QBO, xlsx imports);
  display↔storage mismatch (form truncates, `toCents` rounds); marginPercent
  inversion shape (bit twice); Paid-without-money.
- **Live-DB checks (Iron Law)**: recompute a sample of all loads' settlements
  vs stored values; invariant sums (gross = company cut + driver pay +
  deductions); $0/negative anomaly scan.
- **Models**: Opus finders, Opus verifiers (perspective-diverse: correctness
  lens + reproduce-against-live-DB lens). A money finding without a live repro
  stays PLAUSIBLE, never CONFIRMED.
- **Deliverables**: findings, fix PR(s), invariant unit tests, census rows.

## Phase 2 — Auth / RLS / IDOR

- **Scope**: all API routes, `with-org`, `src/proxy.ts`,
  `db/rls_app_grants.sql`, invitation/role paths, storage pointers
  (fileKey/logoKey), bot initData auth, QBO OAuth.
- **Lenses**: build a **route×guard matrix** — every status/permission the UI
  draws must have matching server enforcement; org scope on every query;
  pointer-scope vs row-scope; role ceilings (owner-minting shape, PR #124);
  bearer/state tokens without exp/nonce (OAuth shape, PR #126).
- **Verify**: `rls-coverage.test.ts` green; cross-tenant probes with two orgs
  on **local docker e2e DB** (never prod); direct-API escalation replays of
  census attack shapes.
- **Models**: Sonnet extractors build the matrix (mechanical); Opus attackers
  walk the **whole matrix** (not chunks — cross-route holes are invisible in
  chunked view), one attacker per census attack shape.

## Phase 3 — DB + concurrency

- **Scope**: Prisma schema, all migrations, raw queries, crons, QBO sync,
  `scripts/` triage.
- **Lenses**: `{not:}` on nullable drops NULLs; `@@unique` on soft-delete
  tables must be partial; bare queries under FORCE RLS see 0 rows; idempotency
  of cron re-runs + QBO push dedupe; race user-path vs cron on two-way Overdue
  sync (just merged — freshest risk).
- **Extra**: schema drift check vs live Neon (`prisma migrate diff`); `scripts/`
  triage — classify dead vs active, flag any `money.ts`/RLS bypass or hardcoded
  creds, propose archiving dead scripts.
- **Verify (Iron Law)**: schema diff clean against live Neon; concurrency
  findings reproduced against local docker e2e DB, never prod.
- **Models**: Sonnet sweeps for greppable Prisma footguns + scripts triage;
  Opus for concurrency (cron-vs-user-path race, QBO idempotency) — interleaving
  reasoning is the hardest class to judge.

## Phase 4 — Client

- **Scope**: `src/components` (~110), `src/app` pages (~113), hooks.
- **Lenses**: `useState(serverList)` snapshots; mutations missing key
  invalidation (C-4); `persistKey` collisions (bit in PR #93); sweep **all**
  portaled `*Content` for bare `z-50` (C-3) — and finally build the lint guard
  the log demands; shared helpers near the server boundary (C-8); Tooltip-in-
  Dialog Escape swallow (C-10).
- **Verify**: `npm run build` (deterministic C-8 gate, zero agents); e2e;
  browser QA on billing/settlement flows.
- **Models**: Sonnet-heavy (pattern classes with known shapes); Opus only for
  verify on High findings.

## Phase 5 — Sweep + guard debt

- **Scope**: **computed remainder** (`git ls-files` minus phases 1–4
  manifests — no silent gaps), `e2e/` coverage vs critical journeys, config
  files, C-9 bot parse-mode injection, silent-failure hunt, dead code (knip).
- **Deliverables**: every Part-3 candidate guard implemented **and proven
  firing** (plant a violation, confirm red); updated census; a final written
  coverage statement (what was audited, what was deliberately excluded).
- **Models**: Sonnet + deterministic tools (knip/depcheck); guard-building via
  standard worker + per-PR gate.

---

## Orchestration mechanics

One **Workflow** per phase, same skeleton:

```
deterministic pre-pass (grep/lint/tsc — free, no agents)
→ manifest builder (chunk files ~1–2k LOC per finder)
→ finder agents (lens × chunk, minimal structured-output schema)
→ dedup barrier (plain code, not agents)
→ adversarial verify (only on deduped findings, perspective-diverse)
→ ranked findings
```

- **Finders are read-only** — no worktree isolation (avoids the worktree-
  verifier blindspot: isolated builder writes to worktree, verifier reads main,
  false "fabricated").
- **Minimal schema on the heaviest agents** — fat schema on a big task kills the
  agent (null result). Check the journal / disk before trusting any null.
- **Deterministic pre-pass first** — greppable shapes (`{not:}` on nullable,
  bare `z-50`, `useState(` with a server prop) are found by grep; agents judge
  hits + hunt non-greppable variants. No tokens spent rediscovering regex hits.

## Model routing (repo rule: Opus = money/auth, Sonnet = pattern, Fable = orchestration only)

| Phase | Finders | Verifiers |
|---|---|---|
| 1 Money | Opus | Opus (correctness + live-DB-repro lenses) |
| 2 Auth | Sonnet (build matrix) | Opus (attackers walk whole matrix) |
| 3 DB | Sonnet (Prisma footguns, scripts) | Opus (concurrency/idempotency) |
| 4 Client | Sonnet | Opus on High only |
| 5 Sweep | Sonnet + tools | standard per-PR gate |

Rationale: model cost tracks **judgment density**, not file count. A misjudged
money/auth/concurrency verdict is an expensive silent wrong; a pattern-sweep
miss is caught cheaply at verify.

## Fable's role (orchestrator + QA gate, never mass-reader, never fixer)

1. **Author** manifests, finder prompts (census rows as few-shot), workflow
   scripts. Prompt quality = audit quality; this is the leverage point.
2. **Monitor + resume** runs; resume dead agents from the journal; never trust a
   null result without checking disk.
3. **Triage between stages** — dedup, kill noise before verify spend, decide
   what escalates to an Opus verifier.
4. **Iron-Law gate** — before any finding reaches the owner as CONFIRMED, verify
   it against the live system myself (live-DB recompute, curl the real endpoint,
   replay the attack on local docker e2e DB). Agents propose; the main loop
   proves. Live-DB/prod measurement stays in the main loop, never delegated.
5. **Synthesize** the ranked report + census rows + guard proposals; spot
   cross-phase patterns that sharpen later prompts.

Not done by Fable: reading 74k lines directly, or writing fixes directly (fixes
route to worker agents — Opus on money/auth — then through the QA gate).

## Fixes: per phase, immediately — not batched to the end

```
findings confirmed → High/Critical fixed now (worker agents; Opus if money/auth)
→ Fable QA gate (tsc·lint·vitest·build + self-smoke)
→ PR → /code-review ultra on the PR if money/auth/migration
→ owner merges → live-DB re-measure → next phase
```

Why per-phase: (1) a confirmed money bug left unfixed while later phases run =
real dollars leaking; (2) don't audit code a fix will rewrite; (3) fix-and-learn
between phases is what sharpens the next phase's prompts. **Exception:** Low /
cosmetic findings accumulate into one phase-5 cleanup PR. Owner merges every PR;
Fable never merges.

---

## UAT track — headed-browser end-to-end (complements the code phases)

Phases 1–5 audit the **code**; this track audits the **running product** the way
real human testers would — headed browser agents (`/browse`), intent charters,
naive-user personas. The two tracks find different bug populations: the 5 issues
of 2026-07-08 (lost load, stuck "+", hover-only aging) were all *runtime/UX*
findings no static sweep would surface. Planned 2026-07-08; independent timing
from the code phases (see Timing).

### Environment — never mutate prod

- **Neon branch DB + local prod build**: `neonctl branches create` off prod →
  full copy of real data (1,400+ loads, real aging) → `npm run build && npm
  start` locally against the branch `DATABASE_URL`. Same bundle as prod, no
  Vercel env dance (env CLI unreliable on this machine), branch discarded after.
- External keys (Resend, Telegram, QBO) left **unset** → charters assert
  graceful degradation, not delivery. Crons triggered via curl with secret.
- Seed on branch: `uat-admin`, `uat-dispatcher` (member role), plus a **second
  org** to prove tenant isolation live, not just via `rls-coverage.test.ts`.
- **Pass 0 exception**: one look-don't-touch agent on live prod ("observe only,
  never submit") for visual verification of the current deploy.

### Method

- **One agent per charter, fresh context** — like handing a script to a new
  hire; no accumulated app knowledge, so discoverability bugs surface.
- **Intent charters, not click scripts** — "book these 3 loads for this week",
  not "click + in Monday cell". An agent that can't find the + IS the finding.
- **Oracles precomputed from DB** — before agents run, the main loop computes
  ground truth via SQL (open AR, per-customer aging buckets, settlement math
  from `money.ts`, unassigned count). Verdicts come from diffing agent
  observations against the truth sheet — Iron Law, never vibes-verification.
- **Scribe format per agent**: step → expected → observed → screenshot path.
  Screenshots mandatory on every claim.
- **Concurrency**: headed = visible windows; cap 2–3 parallel. Mutation
  charters get namespaced entities (`UAT-A-*`, `UAT-B-*`); settlement/cron
  charters run serial.

### Charter catalog (5 passes, ~22 charters)

**Pass 1 — Core money path** (serial, highest stakes):
1. Load lifecycle: create → assign → deliver → invoice → send → mark paid
   w/ payment ref (transitions server-persisted; cents in DB).
2. Billing flow: past-due filter, snooze, mark paid; Overdue(31+) vs
   Past-due(1+) labels; dashboard trio (card/bar/badge) all match truth sheet.
3. Settlement: generate week → recurring deductions auto-apply → statement PDF
   → void → reissue blocked (partial-unique pin); line math vs `money.ts`.
4. Invoice doc `/invoices/[loadId]`: renders, branding, invoice number present.
5. Cron: curl billing cron on branch → Overdue promote/demote + audit row;
   second same-day call is a no-op (idempotency key).

**Pass 2 — Dispatch UX** (regression pins on PRs #189–192 + dispatcher-found bugs):
6. Naive dispatcher adds 3 loads in a row on Week view — "+" persists after each.
7. Create load without pickup date via form (must require) and with garbage
   date via API (must 400); absent-date via API stays legal → Undated rail.
8. Drag day→day, driver→driver, rail→day; touch-emulation drag; persists after reload.
9. Driver colors stable across board/kanban/assign chip; weekend/today tints;
   per-day counts match DB.
10. Cancel a load with revenue → gone from ALL money aggregates
    (`countsForMoney`), still in lifetimeLoads.

**Pass 3 — Every remaining surface:**
11. Dashboard consistency: every tile ↔ source page, after a mutation, WITHOUT
    hard reload (C-4).
12. Customers: aging bars vs truth sheet; create/edit; blocklist add → send
    blocked (web 409 pin).
13. Drivers: create (marginPercent = company cut — enter 12, verify pay math
    not inverted), documents up/download, invite → accept-invite as 2nd user.
14. Reports: builder Summary groupBy/sum vs SQL oracle; P&L month-snap;
    expenses card honest "not synced"; AR-history clean empty state pre-Aug.
15. Settings: branding upload, members, delivery prefs, QBO card dormant.
16. Search + jobs page + audit visibility.
17. Auth: bad creds, session persistence, logout, deep-link redirect.

**Pass 4 — Adversarial** (defect-class driven; overlaps phase-2 lenses but
exercises them through the real running stack):
18. C-2 bypass: API-direct `invoiceStatus: "Overdue"` (reject), blocked-customer
    send via API (409), client-supplied fileKey (IDOR pin — reject).
19. C-5 money fuzz: "1,234.56", "$500", "abc", "0.005", negative, 1e9 in every
    money input; DB shows clean cents or the API 400s — never `||0`.
20. Tenant isolation: org-2 login sees ZERO org-1 data on every page; direct
    URLs to org-1 load/settlement IDs → 404/403.
21. Two-tab race: mark paid in tab A, act on same load in tab B.

**Pass 5 — Cross-cutting sweep:**
22. Mobile viewport (390px), dark mode every page, keyboard-only critical path,
    empty-org state (fresh org-2).

**Out of browser scope (flagged, not silently skipped):** Telegram bot + driver
TMA (need real initData — owner phone smoke), real email delivery, QBO sandbox
push (activation checklist), PDF pixel-fidelity print.

### UAT model routing + verification

Same repo rule (Opus = money/auth, Sonnet = pattern, Fable = orchestration
only), plus **pass-auditing**: a false PASS in UAT is worse than a false FAIL —
it ships a missed bug — so passes get audited, not just failures.

| Work | Model | Verification |
|---|---|---|
| Truth-sheet SQL, env setup, cron curls | Fable (main loop) | is the ground truth |
| Pass 0 prod look-don't-touch | Sonnet | Fable spot-audit ~20% of PASS |
| Pass 1 money path (1–5) | Opus drives | Fable audits 100% of PASS + FAIL vs truth sheet |
| Pass 2 dispatch UX (6–10) | Sonnet | Fable re-verifies FAIL, spot-audits ~20% PASS |
| Pass 3 surface sweep (11–17) | Sonnet; charter 13 → Opus | FAIL re-verified, ~20% PASS audited; charter 13 → 100% |
| Pass 4 adversarial (18–21) | Opus drives (in-session probing) | Fable audits 100% — false "rejected correctly" = shipped vuln |
| Pass 5 cross-cutting (22) | Sonnet | screenshot spot-audit |
| Triage, DEFECT_LOG mapping, report | Fable | — |

Opus **drives** (not just judges) passes 1 and 4: hostile probing and money
anomaly-chasing need in-session judgment — a post-hoc judge can't steer the
next payload. Haiku nowhere: browser charters need naive-tester judgment.

### Deliverable

Pass/fail matrix per charter + evidence screenshots + defects ranked
Blocker/Major/Minor/UX-polish, each mapped to a defect-log class, with a
"ship-blocker?" verdict line. Confirmed bugs → census rows + fix batches via
the standard per-phase fix pipeline above.

### UAT cost + timing

~4–4.5 h full (setup 40 min, passes ~3 h, re-verify + report 40 min). Core
variant (passes 0–2 only) ~90 min.

Sequencing (decided 2026-07-08): **core UAT right after the 07-09 cron-flip
verification** (deploy `8b01140` unsmoked, 4 fresh PRs = peak regression
window) → fix fallout → **full UAT (passes 3–5) before Phase D starts** (clean
baseline so post-D bugs are provably D's) → after Phase D, targeted rerun of
settlements + billing charters only → full suite again only at a real
milestone (new-org onboarding / QBO activation). Pass 4 findings feed code
phase 2's attack shapes and vice versa.

**Triggers**: owner says **"run UAT"** (full) or **"run UAT core"** (passes
0–2). Setup step 1 either way = Neon branch; zero prod risk.

---

## Timing decision (owner, 2026-07-08)

Run **after** current implementations + product enhancements are complete, as
the **#1 priority item**. Not "before launch" — system is already in production
on real money. Suggested run order once triggered:

1. Phases 1–2 first (money daily, authz exposed to real users now).
2. Phase 3 before financial phases D/E (D/E stack logic on schema + crons;
   audit the foundation first, findings feed D/E design).
3. Phases 4–5 interleave (lower stakes, no urgency coupling).

Runs parallel to — not blocking — the pending Phase C owner prod-smoke and the
07-09 cron verification.

## Trigger

Owner says **"run phase 1"**. Fable writes that phase's file manifest + workflow
script for owner approval **before** spawning agents. Each phase gates on owner
go-ahead and ends with PR(s) the owner merges.

UAT track: owner says **"run UAT"** (full, ~4–4.5 h) or **"run UAT core"**
(passes 0–2, ~90 min). First step either way = Neon branch off prod; browser
agents never touch the live DB.