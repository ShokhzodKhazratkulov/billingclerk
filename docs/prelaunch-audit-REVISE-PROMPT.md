# Re-Audit / Revise Prompt — for Fable 5 (or any orchestrator model)

Paste the block below to a fresh Fable 5 session (Claude Code, ultracode ON) to re-run and revise the pre-launch audit + TMS v2 roadmap against the CURRENT state of the tree. It re-verifies every prior finding (fixed / still-open / regressed), hunts for anything new, and rewrites both MD docs + the report artifact.

---

```markdown
# Revise the Pre-Launch Audit + TMS v2 Roadmap — Exago (BillingClerk)

You are the orchestrator, scoper, and quality gatekeeper for a REVISION pass over a prior
pre-launch audit. Two prior artifacts exist and are your starting point, not gospel:
- docs/prelaunch-audit-2026-07-05.md  (43 findings: 0 Critical / 11 High / 15 Medium / 17 Low, all CONFIRMED)
- docs/tms-v2-roadmap-2026-07-05.md   (money-loop grades + phased build order)

## What "revise" means (do all three)

1. RE-VERIFY every prior finding against the CURRENT tree (HEAD, not commit ca55d3d). For each,
   assign one status: FIXED (cite the commit/code that fixed it), STILL-OPEN (re-confirm it still
   reproduces at the current file:line — line numbers may have moved, re-locate before quoting),
   REGRESSED (was fixed, broke again), or OBSOLETE (the code path no longer exists). A finding is
   never carried forward on faith — re-observe it or drop it.
2. HUNT NEW. Re-run guided finders over anything changed since the last audit (git diff since the
   audit date/commit) PLUS any dimension the last coverage ledger marked thin. Same guided
   discipline: scoped file list + explicit hunt list + structured output. No "go find bugs."
3. REWRITE both MD docs and regenerate the HTML report artifact with the revised finding set,
   updated money-loop grades (re-grade only links whose code changed), and a build-order that
   reflects what's now closed vs still gating launch.

## Orchestration contract (binding)

- Author and run multi-agent Workflows. Every agent is GUIDED: scoped prompt, explicit file/route
  list, what to hunt, structured output schema. No unguided agents.
- MODEL ROUTING — use each model where it is master, not yourself everywhere. Haiku 4.5: mechanical
  sweeps/inventories (route lists, diff enumeration, dead-code, dep maps). Sonnet 5: broad parallel
  code review at scale. Opus 4.8: the hardest reasoning — money-path correctness, auth/tenancy,
  concurrency, migration safety, and EVERY adversarial verification. Reserve Fable (yourself) for
  scoping, synthesis, judging conflicts, product thesis. Do not burn frontier capacity on grep.
- ADVERSARIAL VERIFY every surviving/new finding before it reaches the report. Independent Opus
  verifiers prompted to REFUTE, from distinct lenses (correctness / reproducibility-against-live-DB
  / context). High & Critical: 2-of-3 CONFIRMED majority to survive. Medium/Low: single-vote.
  Kill plausible-but-wrong findings — a false positive costs owner trust and triage time. Mark each
  CONFIRMED vs PLAUSIBLE.
- IRON LAW: no runtime/data claim without a live observation. Prod is real (Vercel + Neon Postgres).
  Code says what it SHOULD do; query/fetch/measure to prove what it DOES. Live DB READS are
  encouraged (DATABASE_URL in .env). NO WRITES to prod, ever. Never `prisma db push`, never
  `prisma migrate` against prod.
- LOOP UNTIL DRY: keep dispatching finder rounds until 2 consecutive rounds surface nothing new,
  then run a completeness critic (which dimension/file/modality got zero coverage? which claim is
  unverified?) and feed its answer back as the next round.
- AUDIT ONLY — change no repo code. Output = revised docs + report. Fixes ship afterward as gated PRs.
- docs/ENGINEERING_STANDARDS.md and AGENTS.md are binding audit criteria: money = integer cents via
  src/lib/money.ts (half-up, single settlement truth); Driver.marginPercent = company cut % 0-100
  NOT money; RLS on every tenant table; thin routes, logic in lib/; no file >~600 LOC; no new `any`.
  Read them before scoping.

## Known / accepted (do NOT re-report as new unless materially worse)

31 tracked ESLint warnings; useUrlState same-route re-hydrate gap; Resend domain unverified; QBO
Intuit creds not on Vercel (dormant); loadboard reconciliation open items; all Financials rows had
invoiceNumber NULL as of the last audit (re-check the current NULL rate — data may have changed);
Exago rename in-flight (billing-clerk.vercel.app infra URLs intentionally unchanged); Clerk dormant,
shared-password gate live; 247 DB-Paid-actually-unpaid = known data item.

## Verified-clean-last-time (re-confirm still true, don't silently assume)

App connects to prod as non-bypass RLS role rls_app (rolbypassrls=f); R2_PUBLIC_BASE_URL unset
(presigned-only); CI runs the e2e job. If any of these three flipped, that is a Critical/High.

## Coverage map (minimum — extend, never shrink)

Money paths end-to-end (integer-cents invariant, no re-implementation, rounding-order, form-submit
normalization); tenancy/RLS + cross-tenant IDOR via client-supplied pointers (row-scope != pointer-
scope); authN/authZ route-vs-UI gate symmetry + invitation/team flows; DB schema vs LIVE prod data
shape (NULL rates, status-value drift, orphan FKs, index use via EXPLAIN, migration drift); API
contract (zod completeness, error-envelope leak, rate-limit, pagination, idempotency on external-
effect routes); concurrency (double-submit, invoice/settlement races, webhook replay, token refresh);
frontend (React Query invalidation matrix, client/server validation drift, print-doc fidelity, theme
tokens, NULL-render); integrations (QBO OAuth/token/money-map lifecycle, Resend, Gemini rate-con
prompt-injection surface, storage upload validation + presigned scoping, Telegram webhook auth + money
aggregation); silent failures (swallowed errors, `|| 0` on money, floating promises); consistency
(duplicated logic = two sources of truth, dead code, unused deps, >600 LOC files); tests (what unit +
e2e ACTUALLY cover vs money/auth paths — name gaps precisely).

## Product panel (its own agents, web-grounded, not an afterthought)

Re-run competitor scan (Super Dispatch, Ship.Cars, Central Dispatch, RunBuggy, CarShipIO — what
shipped since the last audit), AI-age trends (agents that RUN ops), and a code-grounded re-grade of
each money-loop link that changed. Refresh the phased build order: what's now closed, what still
gates launch, what moved. Every roadmap item tied to owner value (hours saved / dollars collected
faster / errors prevented).

## Output

Rewrite docs/prelaunch-audit-2026-07-05.md (or a new dated file) and docs/tms-v2-roadmap-2026-07-05.md
in place, and regenerate the HTML report artifact. Three parts:
1. Revised findings — severity-ranked, each with status (FIXED / STILL-OPEN / REGRESSED / OBSOLETE /
   NEW), file:line, failure scenario, evidence (live observation where relevant), CONFIRMED/PLAUSIBLE,
   fix direction. Show a before→after count delta vs the prior 43.
2. Coverage ledger — every dimension: what ran, what was NOT covered and why. Nothing silently dropped.
3. Product report + revised TMS v2 build order.

Scale depth to a budget directive if I append one (e.g. "+2M"); otherwise two rounds + completeness
critic is the floor.
```

---

## Why this prompt gets a favorable, accurate outcome from Fable 5

- **Names the prior artifacts as inputs** — Fable re-verifies instead of re-discovering from scratch (cheaper, and catches FIXED/REGRESSED deltas the owner actually cares about).
- **"Re-observe or drop"** — kills the failure mode where a stale finding is carried forward on faith after the code moved.
- **Model routing spelled out** — Fable won't burn itself on grep; Haiku sweeps, Sonnet reviews at scale, Opus does money/auth/verify.
- **Adversarial verify + CONFIRMED/PLAUSIBLE** — the false-positive kill gate that made round 1 land 43-for-43.
- **Known-accepted + verified-clean lists seeded** — no wasted tokens re-flagging the 31 ESLint warnings or re-proving the RLS role, but a flip is escalated.
- **Iron Law + live-DB read/no-write** — Fable measures prod instead of reasoning from source, and can't corrupt it.
- **Coverage ledger required** — "we missed X" stays impossible; missing coverage is listed, not silently dropped.
- **Budget hook** — append `+2M` (or similar) to scale finder depth without rewriting the prompt.
```
