<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Money

All money is stored and computed as **integer cents** — never Float. The single
source of settlement truth is `src/lib/money.ts` (half-up rounding); never
re-implement its formulas elsewhere.
`Driver.marginPercent` is the **company's cut** percentage (0–100), not money.

# Database / migrations

There is a baseline migration at `prisma/migrations/0_squashed_baseline`, marked applied
against the live Neon DB. Use `prisma migrate dev` (local) / `migrate deploy`
(prod) for future schema changes — do NOT run `prisma db push` against prod, it
bypasses migration history and can drift the schema.

# Public identity and technical lineage

**Haulspan** is the approved master brand. The Ant Design web TMS is **Haulspan Command**.
`BillingClerk` remains the repository's technical lineage, not the public product name.
Read `docs/HAULSPAN_BRAND_ROLLOUT.md` before changing product names, marks, metadata,
integration copy, or compatibility identifiers.

- Do not run a global product-name replacement. Classify every occurrence as public
  copy, technical contract, external-data key, test fixture, or historical evidence.
- Preserve repository/package names, deployment URLs, API paths, database names,
  environment variables, auth callbacks, storage and provider keys, analytics IDs,
  the Ant CSS key `bc`, and cookies such as `bc:sidebar` unless a separately approved
  migration names the compatibility plan.
- Keep historical PR, incident, defect, audit, and migration evidence unchanged.
- All mobile branding and implementation work is explicitly deferred. Do not change
  `apps/mobile/**`, mobile release identifiers, mobile assets, mobile-facing API
  fallbacks, store metadata, or signing configuration as part of the TMS rollout.
- New public TMS copy uses Haulspan naming. Centralize identity values when the code
  rollout begins instead of duplicating literals across surfaces.

# Session handoffs

`docs/handoffs/` holds dated end-of-session memory (state, owner decisions, environment recipe,
open items). Read the newest one before resuming work: `docs/handoffs/2026-09-08-mobile-launch-readiness.md`.

# Engineering standards (READ FIRST)

`docs/ENGINEERING_STANDARDS.md` is the anti-vibe-code contract for this repo:
money=integer-cents via `money.ts`, date-day math via `date-utils.ts`, RLS on
every tenant table (`rls-coverage.test.ts` enforces), thin routes + logic in
`lib/`, no file >~600 LOC, no new `any`, and the per-change ritual
(tsc + lint + tests + build + LIVE-DB measurement + adversarial review on money/auth/
concurrency/migration changes, then PR→deploy→**self-smoke the real user journey**).
Follow it on every change.

# Defect immune system (CHECK EVERY CHANGE)

`docs/DEFECT_LOG.md` is the census of every bug this project has hit, rolled into
recurring classes, each with a standing prevention. **Read the log for the current
class list — do not trust a count quoted here or anywhere else.** The headings are
neither contiguous nor in order, so a hardcoded checklist silently omits the newest
classes — which are usually the ones that just bit us.
**Before finishing any change, check it against these classes** — the
top offenders are **C-2 display-only-guard-not-enforced** (is this status/permission
enforced server-side, or only drawn?), **C-4 cache-coherence** (route mutations
through `useMutation` invalidating every affected key; no `useState(serverList)`),
**C-5 money-boundary** (integer cents via `money.ts`, throw on garbage, never `||0`),
**C-1 DB-semantics** (Prisma `{not:}` on a nullable column drops NULLs; `@@unique`
on a void/soft-delete table must be PARTIAL; bare queries under RLS see 0 rows),
and **C-8 client/server bundle-boundary** (a `"use client"` component importing a
module that transitively pulls in `db`/`with-org`/`qbo`/`pg` breaks the build with
"Can't resolve 'dns'/'fs'" — tsc+vitest stay green, only `npm run build` catches it;
shared helpers imported by client code must live in a ZERO-server-import module).
Some classes have automated CI/lint guards (see `eslint.config` local rules +
`DEFECT_LOG.md` Part 3). **Every new bug found → append it to the log** with a
"why didn't our process catch this?" line; a class that bites twice earns a guard.

# Development model orchestration

The coordinating session owns the final decision, edits, and verification. Today that is
Claude Code on Claude Fable 5.1 or Codex on GPT-6 Astra; delegated agents and Workflow
stages are advisors or bounded workers whose evidence the coordinator reads and stays
responsible for. Route by model alias, never by a provider-specific model ID:

- `opus` (Claude Opus 5): architecture and adversarial review involving money,
  auth/tenancy, concurrency, migrations, or cross-system failure modes.
- `sonnet` (Claude Sonnet 5): bounded implementation, refactors with a clear plan, test
  repair, live-system investigation, and mechanical sweeps.
- `haiku` (Claude Haiku 4.5): cheap repository discovery, inventories, and summarization.
- `fable` (Claude Fable 5.1): coordination, synthesis, adjudication, and gatekeeping only.
  Fable never does fan-out labor; a Workflow staffed with Fable alone violates this rule.
- Every Workflow `agent()` call and every delegated Agent carries an explicit `model`,
  because an omitted model silently inherits the coordinator's model.
- Do not convene multiple models for routine or mechanical work. Convene a coordinator +
  Opus + Sonnet council only when independent disagreement can change a consequential
  decision.
- Delegated agents do not commit, push, deploy, mutate cloud resources, or handle secrets,
  and they never read or modify the product's `BEDROCK_*` environment, Bedrock
  integration, or IAM user. The coordinator reviews their output and performs any
  authorized state-changing action.
- Canonical code-review and deployment routing above still wins. Model consultation is
  supplementary and never bypasses the repository's required validation ritual.
