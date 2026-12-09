# scripts/

One-liner per script. **Operational** = safe/expected to run again. **One-shot historical** = ran once against prod for a specific migration/import; kept for audit trail — do not re-run without reading the header first. All DB scripts are RLS/GUC-scoped and most default to dry-run (`--write` to commit).

## Operational

- `assert-rls-role.mjs` — deploy-time gate inside `npm run build`: fails the build if `DATABASE_URL` isn't the non-superuser `rls_app` role.
- `generate-brand-tokens.mjs` — generates the web-only TypeScript and CSS token outputs from `design-tokens/haulspan.tokens.json`; `--check` fails on generated-output drift.
- `set-webhook.ts` — idempotent: points Telegram at the deployed `/api/telegram` route with the secret token. Run at cutover or URL change.
- `set-commands.ts` — idempotent: registers the bot's "/" command menu with Telegram. Run after command changes.

## Read-only audits (safe anytime)

- `query-loadboard-landed.mjs` — what the loadboard import actually landed in prod.
- `diff-billing-doc.mjs` — cross-check the source Billing xlsx (flat AR ledger) against the TMS DB.
- `loadboard-excel-totals.mjs` — extract the LoadBoard xlsx's own printed totals strips as source-of-truth grand totals.
- `assess-loadboard-geo-formatting.mjs` — origin/destination formatting quality on imported loadboard loads.
- `map-customer-cleanup.mjs` — analysis of Customer-table dedup needed after the loadboard import.

## One-shot historical (Jun–Jul 2026 loadboard/Ship.Cars migration)

- `import-loadboard.mjs` — migrated the hand-built car-haul LoadBoard xlsx (27 weekly tabs) into real Load + Financials rows.
- `import-shipcars-contacts.mjs` — seeded the Customer (broker) directory from Ship.Cars order exports.
- `cleanup-loadboard-data.mjs` — first post-import cleanup pass (dry-run by default, audited).
- `cleanup-loadboard-typos.mjs` — second pass: merged typo/doubled-letter broker variants.
- `link-shorthand-to-canonical.mjs` — linked loadboard shorthand broker names to canonical Ship.Cars customers.
- `backfill-customer-id.mjs` — stamped `Load.customerId` on legacy loads predating the Customer FK.
- `backfill-due-dates.mjs` — backfilled `dueDate` on unpaid loadboard loads so AR aging works.
- `apply-billing-unpaid.mjs` — applied the billing ledger's UNPAID flags to the TMS.
- `loadboard-parse.mjs` — dependency-free xlsx reader shared by the importers (library, not a runnable job).
