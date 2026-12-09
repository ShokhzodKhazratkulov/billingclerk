# BUILDER B3b — money screens composition rebuild

Branch mobile/launch-readiness-0908, apps/mobile. No commits/pushes made (per instructions).

## FILES CHANGED

### Rewritten screens (SignalCard/SignalAction/StatusPill/SectionHeading → FieldScreen/FieldAction/FieldAlert/StatusIndicator/SectionHeader/ActionRow)
- `src/screens/money-screen.tsx` — no-access branch now `FieldScreen` + `ScreenIdentityHeader` + `FieldAlert tone="info"`.
- `src/screens/office-money-screen.tsx` — full rebuild.
- `src/screens/driver-earnings-screen.tsx` — added `ScreenIdentityHeader`; swapped local duplicate `ActionRow`/`SignalCard`/`SignalAction` for the shared `@/design` primitives; body composition (hero/ledger/reconciliation) left untouched per "preserve 24-driver-pay.png".
- `src/screens/load-finance-screen.tsx` — full rebuild.
- `src/screens/settlement-detail-screen.tsx` — full rebuild (was in typography-guard's `LEGACY_EXEMPT`, now fully enforced, 0 of ~35 `<Text>` unprotected).
- `src/screens/expenses-screen.tsx` — full rebuild (Approve/Reject Pressables, their 44pt targets, hitSlop and colors left exactly as instructed — "keep").
- `src/screens/cod-report-screen.tsx` — full rebuild. All mutation/query logic (outbox, idempotency keys, invalidation) untouched — only the render tree changed.

### New `*-contract.ts` + `*-contract.test.ts` pairs (Deliverable H)
- `src/screens/office-money-contract.ts` / `.test.ts` — `receivableStatusTone`, `oldestOverdue`, `officeMoneyMeta`.
- `src/screens/load-finance-contract.ts` / `.test.ts` — `loadFinanceStatusLabel`/`loadFinanceStatusTone` (folds two StatusPills into one `StatusIndicator`), `loadFinanceDetailRows`, `MARK_PAID_BLOCKED_LABEL`.
- `src/screens/settlement-detail-contract.ts` / `.test.ts` — `settlementPaySummaryRows`, `settlementTripRows` (loads joined `' · '`, never `'  |  '`), `settlementDirectLoadRows`.
- `src/screens/expenses-contract.ts` / `.test.ts` — `expenseStatusTone`, `expenseCategoryLabel`/`EXPENSE_CATEGORY_LABELS` (replaces the app's only `textTransform: 'capitalize'`).
- `src/screens/cod-report-contract.ts` / `.test.ts` — `codExistingStatusTone`/`codExistingStatusLabel`.

### Modified existing contract
- `src/screens/driver-earnings-contract.ts` — added `tripReference()`: a Trip row now labels with the LOAD number the Trip references (`Trip BC-10482`) when one exists, falling back to the bare Trip number (`Trip T-10482`) only when it doesn't. Updated the demo fixture's `loads[].loadNumber` from the invented `HL-…` prefix to the app's real `BC-…` convention (matches `domain/fixtures.ts`).
- `src/screens/driver-earnings-contract.test.ts` — updated the pinned label assertion, added a fallback-to-`T-` case.

### Deleted (Deliverable A)
- `src/components/signal-card.tsx`, `src/components/section-heading.tsx`, `src/components/status-pill.tsx`.

### Rewritten guard
- `src/components/signal-tone.guard.test.ts` — was pinned to the old `SignalCard tone="primary"` idiom; now guards: (1) the three deleted files stay deleted, (2) none of the 7 money screens re-import the legacy vocabulary, (3) none paint a `*Soft` fill directly, (4) every money-writing primary action is `FieldAction tone="primary"`, (5) every Retry stays on the (default) primary tone, (6) `heroValue`-styled `Text` is never paired with a semantic status colour (money law: status recolours a word, never the number).

### Shared test file (edited, not owned outright — narrow, additive edits only)
- `src/design/typography-guard.test.ts` — shrank `LEGACY_EXEMPT` (removed `components/signal-card.tsx` [deleted file] and `screens/settlement-detail-screen.tsx` [now fully migrated]); moved `settlement-detail-screen.tsx` and `driver-earnings-screen.tsx` into `MUST_BE_ENFORCED`; removed `components/section-heading.tsx` from `MUST_BE_ENFORCED` (deleted file); removed the now-dead `SINGLETON_ALLOWLIST` entries (`expenses-screen.tsx#heroValue`, `#rowTitle`, `office-money-screen.tsx#subValue`, `section-heading.tsx#title`) since those literal-fontSize style objects no longer exist anywhere in the seven screens.

### Routing
- `src/app/(tabs)/money/_layout.tsx` — `headerShown={false}` (was `true`); each screen now supplies its own `ScreenIdentityHeader`.
- `src/app/settlements/latest.tsx`, `src/app/finance/[loadId].tsx`, `src/app/finance/expenses.tsx`, `src/app/finance/[loadId]/cod.tsx` — reviewed, unchanged: native header titles were already correct per spec §1 (pushed screens keep the native header, no duplicate H1), and none of my rewritten screens render a second title.

## DESIGN DECISIONS
- **ScreenIdentityHeader badge**: the component's `badgeLabel`/`badgeTone` are required props with only `'success'|'action'|'neutral'` tones — no `'warning'`. So the header badge carries **identity** (role label, `badgeTone="neutral"`), never the money status; the money status stays where the law puts it — a `StatusIndicator` in the body (hero row / receivable row), never duplicated into the header pill.
- **Header title per role**: uses `ROLE_TAB_LABELS[profile.role].money` everywhere (not a hardcoded "Money"/"Pay"), so an accountant's tab (labelled "Billing") gets a header that says "Billing", matching the tab bar.
- **office-money "Oldest overdue"**: instead of a bespoke amber component, it's a `SectionHeader` + the SAME flat `ReceivableRow` used in the full list below — one row grammar, and the amber overdue clause is a nested `<Text>` span inside the row's meta line (word-level colour), never a card fill.
- **load-finance "two StatusPills → one StatusIndicator"**: `loadFinanceStatusLabel` folds invoice state + COD into one label (`"Invoiced · COD"`); COD always outranks the invoice state for tone (amber) since it's the more operationally urgent fact.
- **settlement-detail demo**: reuses `driverEarningsFixtureFor` (already exported, already tested) rather than inventing a second fixture — a driver opening "Open statement" in demo now sees the same statement the Pay tab promised, instead of "Live statements require a driver account" (that message is kept only for the edge case of a non-driver role hitting this route while demo).
- **expenses Approve/Reject**: left byte-for-byte as instructed (44pt `minHeight`, `hitSlop={8}`, `dangerInk`/`successInk`) — only their SignalCard-per-row wrapper was flattened.
- **Trip reference numbering**: `tripReference()` prefers the load number a Trip references (cross-references Dispatch/Load-detail, which both use `BC-…`) and falls back to the bare `T-…` Trip number only when no load is attached.
- **No screen paints a `*Soft` palette colour directly** anymore (verified by grep + the new guard) — every soft/tinted surface in these seven screens now goes through `FieldAlert`/`StatusIndicator`, never a screen's own JSX.

## TESTS (name — what reddened before the fix)
- `office-money-contract.test.ts` (10) — new: `receivableStatusTone` (Paid→success/Overdue→warning/else neutral), `oldestOverdue`, `officeMoneyMeta` ("Nothing outstanding." exact copy, pluralization).
- `load-finance-contract.test.ts` (9) — new: `loadFinanceStatusLabel`/`Tone` (COD folding + outranking Paid), `loadFinanceDetailRows` (trip-scope vs direct-load row set, never defaults an unmeasured `Received` to $0, conditional Paid/Reference/COD-due rows).
- `settlement-detail-contract.test.ts` (9) — new: `settlementPaySummaryRows` (zero-value lines omitted, exactly one `dividerBefore`, exactly one `strong` row, carry-balance rows gated), `settlementTripRows` (never the old `'  |  '` delimiter), `settlementDirectLoadRows`.
- `expenses-contract.test.ts` (5) — new: `expenseStatusTone`, `expenseCategoryLabel` covers all 5 categories without a CSS transform.
- `cod-report-contract.test.ts` (3) — new: `codExistingStatusTone`/`Label`.
- `driver-earnings-contract.test.ts` — reddened & fixed: `'maps loadNumber and netCents straight through, in trip order'` expected `label: 'Trip T-10482'`; renamed to `'labels a Trip row with the LOAD number...'` and now expects `'Trip BC-10482'` (fixture prefix changed `HL-` → `BC-`); added `'falls back to the bare Trip number when a Trip references no load'`.
- `signal-tone.guard.test.ts` — fully rewritten (42 tests): deleted-file existence, no legacy-component imports/JSX, no direct `*Soft` fills, `FieldAction tone="primary"` on the 3 money-writing CTAs, Retry never on a non-primary tone, `heroValue` never near a semantic ink colour.
- `typography-guard.test.ts` — unchanged assertions, updated fixtures (`LEGACY_EXEMPT`/`MUST_BE_ENFORCED`/`SINGLETON_ALLOWLIST`); all 268 tests pass, including `settlement-detail-screen.tsx` and `driver-earnings-screen.tsx` now enforced at zero ad-hoc fontSize/fontWeight literals.

## GATES (run from apps/mobile)

### `npm run typecheck`
```
> @billingclerk/mobile@1.0.0 typecheck
> tsc --noEmit

(no output — clean)
```
One error was hit and fixed during the build: `expenses-screen.tsx(338,114): error TS2345` — a queued outbox claim's `category` is an untyped `string` on the durable record, not the narrow `ExpenseCategory` union; `expenseCategoryLabel`'s param type was widened to `string` with a safe fallback to the raw value for an unrecognized category.

### `npx vitest run`
```
 Test Files  2 failed | 154 passed (156)
      Tests  1 failed | 2668 passed (2669)
```
All 8 of my test files pass in full (371/371 when run in isolation). The 2 residual file-level failures (`expense-recovery.test.ts` a failed-to-parse suite, `stop-closeout-screen.guard.test.ts` 1 failing assertion) are outside my ownership — see SKIPPED.

### `npm run lint`
```
> @billingclerk/mobile@1.0.0 lint
> eslint .

/Users/usaid/Developer/BillingClerk/apps/mobile/src/design/containers.test.ts
  4:1  warning  Import in body of module; reorder to top  import/first
  5:1  warning  Import in body of module; reorder to top  import/first

✖ 2 problems (0 errors, 2 warnings)
```
0 errors. The 2 warnings are pre-existing, in a file I don't own (`src/design/containers.test.ts`).

### `npm run check:loc`
```
> @billingclerk/mobile@1.0.0 check:loc
> node scripts/check-loc.mjs

src/screens/inspection-screen.tsx: 610 lines exceeds 600
```
Not one of my files (largest of mine is `expenses-screen.tsx` at 476 lines).

## SKIPPED / not mine, observed during gate runs
- `src/lib/expense-recovery.test.ts` — fails with a parse error (`Expected 'from', got 'typeOf'`) inside `./finance` or `./api-error`. Both are `src/lib/**`, outside my ownership; `tsc --noEmit` on the whole tree is clean, so this reads as another builder mid-edit on a shared lib file, not a defect I introduced. Did not touch.
- `src/screens/stop-closeout-screen.guard.test.ts` — `'asks the server only on a COD load'` fails; `stop-closeout-screen.tsx` is not in my file list (owned by the trip/stop builder). Did not touch.
- `src/screens/operations-today-contract.test.ts` — was failing (`watchRows` ordering) earlier in the session; self-resolved by the owning builder before my final gate run, no action from me.
- Did not add a repo-wide "no numeric padding literal in a `content:`/`container:` style key" guard (S7's suggested follow-up) — not in my deliverable list (A–H) and no such guard exists yet anywhere in the tree to extend; I followed the rhythm law (`mobileLayout.screenGutter`/`sectionGap`/`bottomClearance`) by hand in all seven screens instead.
- Did not touch `src/app/finance/[loadId].tsx`'s native title ("Load finances") or the other two `finance/**` route titles — already correct per spec, no finding called them out.

## Verification notes
- `grep -rn "SignalCard\|SignalAction\|SectionHeading\|StatusPill"` across `src/` after deletion: only comments remain, in files I don't own (`src/domain/types.ts`, `src/design/contrast-gate.test.ts`) plus one explanatory comment of my own in `load-finance-contract.ts` — no live imports anywhere.
- `grep` for literal `fontSize:`/`fontWeight:` and for `*Soft`/`borderRadius: <number>` in all seven rewritten screens: zero hits.
