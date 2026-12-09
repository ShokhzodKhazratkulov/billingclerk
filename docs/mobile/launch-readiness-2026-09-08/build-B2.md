# BUILDER B2 — bounded correctness fixes — report

Repo `/Users/usaid/Developer/BillingClerk`, branch `mobile/launch-readiness-0908`, app `/Users/usaid/Developer/BillingClerk/apps/mobile`. No commits/pushes made (per instructions).

## FILES CHANGED

- `src/navigation/role-navigation.ts` — added `TAB_BAR_ORDER` (the real left-to-right render order from `(tabs)/_layout.tsx`: today, operations, loads, inbox, money, team, more — which is NOT `nativeTabsForRole`'s object-key order) and `initialTabForRole(role)`, the first tab in that order that is `visible` for the role (M-38).
- `src/navigation/role-navigation.test.ts` — added `initialTabForRole` describe block: every role lands on a visible tab; dispatcher lands on `operations` (Today is the one tab hidden for dispatcher); every other role lands on `today`; a dedicated test proves the fix uses render order, not object-key order (dispatcher has both `loads` and `operations` visible — object-key order would wrongly answer `loads`).
- `src/app/index.tsx` — rewritten to render nothing until `useApp().isReady`, then `<Redirect href={`/(tabs)/${initialTabForRole(profile.role)}`} />` instead of the hardcoded `/(tabs)/today` (M-38).
- `src/app/_layout.tsx` — root `Stack` `screenOptions` gained `headerBackTitle: 'Back'`. Checked `node_modules/expo-router/build/react-navigation/native-stack/types.d.ts`: no `headerBackAccessibilityLabel` / `headerBackTitleVisible` exists in this expo-router version, so `headerBackTitle` (combined with the pre-existing `headerBackButtonDisplayMode: 'minimal'`, which only hides the label visually) is the only lever expo-router 57 exposes for the back button's accessibility label (M-19).
- `src/providers/app-provider.tsx` — `recordDemoSignature`, `executeWorkflow` (demo branch), and `reportVehicleMissing` (demo branch) now read the current demo load via `demoLoadWithOverrides(loadId)` (store-backed, always current) instead of the `loads` `useMemo` snapshot, and write through `commitDemoLoadOverrides` instead of `setDemoLoadOverrides` directly. The state/ref wiring itself was extracted to `use-demo-load-overrides.ts` to stay under the repo's 600-LOC file ceiling (M-32).
- `src/providers/demo-overrides.ts` (new) — `DemoLoadOverridesStore`, the pure, framework-free class that is the actual M-32 fix: `commit(updater)` mutates `this.current` synchronously (no React render dependency), `readLoad(base)` merges it onto a fixture load.
- `src/providers/demo-overrides.test.ts` (new) — reproduces the exact race: sign `vehicle-005b` then `vehicle-005c` on the multi-vehicle fixture (`load-005`) via `store.commit`, then run `confirm-pickup-inspection` in the same synchronous pass — succeeds. A companion test runs the identical `runDemoWorkflow` call against the *stale, pre-commit* load and confirms it reproduces the exact old refusal (`ApiRequestError` reason `inspection_missing`, message "2 vehicles still need evidence…") — this is what the bug looked like before the fix.
- `src/providers/use-demo-load-overrides.ts` (new) — thin hook wrapper (`useState` + `useRef(new DemoLoadOverridesStore())` + `useStableCallback`) that gives `app-provider.tsx` a component-scoped store; split out purely to keep `app-provider.tsx` under the 600-LOC ratchet (was 626 lines with the fix inlined; is 596 now).
- `src/domain/demo-workflow.ts` — grammar fix: `still need evidence` → `still ${count === 1 ? 'needs' : 'need'} evidence` (M-35).
- `src/domain/demo-workflow.test.ts` — added a test pinning both grammatical forms: "1 vehicle still needs evidence…" and "2 vehicles still need evidence…".
- `src/domain/fixtures.ts` — `demoProfile(role)` now grants `capabilities: ['messages.view']` to `driver` and `dispatcher` only (the two roles `nativeTabsForRole` shows the Inbox tab to) instead of `[]` for everyone (M-20/M-40). Added four new pure fixture functions: `demoConversations()` (3 conversations — BC-10482 and BC-10491 from dispatch, BC-10476 from the demo driver persona), `appendDemoMessage(conversations, message, target)` (pure local-append merge for demo `sendMessage`), `demoActivityEvents(loadId)` (3 fixture activity rows), `demoCodPrompt(loadId)` (schema-valid `CodPromptResponse`, `isCod: true` for `load-002`/BC-10491, honest `isCod: false` for anything else, never throws).
- `src/domain/fixtures.test.ts` — added tests: capability grants exactly match Inbox-tab visibility; `demoConversations()` validates against the real `operationsInboxSchema`, covers load-001/load-002, includes a driver-authored message; `appendDemoMessage` appends to the right conversation without mutating others, and opens a new one when nothing matches; `demoActivityEvents` validates against `operationsActivitySchema`; `demoCodPrompt` validates against `codPromptResponseSchema` for both the COD load and a non-COD/unknown load, never throwing.
- `src/lib/operations.ts` — `useOperations`: `enabled` gate now also requires `!demoEnabled` (so the newly-granted `messages.view` capability cannot fire a live network request in demo — the exact M-41 pattern); demo mode returns `demoConversationList` (seeded from `demoConversations()`), `isLoading: false`, `exceptions: []`, and a `sendMessage` that appends locally via `appendDemoMessage` and resolves `{queued: false, ...}` (never the "saved for delivery" queued alert, which would be a lie in demo). `useLoadOperationsActivity`: same `!demoEnabled` gate; demo mode returns `demoActivityEvents(loadId)` (M-20/M-40).
- `src/lib/finance.ts` — `fetchCodPrompt(loadId)` (the ONE function touched, per the task's explicit carve-out — this file is not otherwise in B2's ownership): checks `mobileRuntimeModes.demoMode` first and returns `demoCodPrompt(loadId)` without ever calling `apiRequest`, closing the one demo screen that reached live infra (M-41).
- `src/pti/pti-demo-fixtures.ts` — added `demoPtiHistory()`, a pure function returning one fixture `PtiHistoryRow` (same equipment identity — `demo-truck-101`/`demo-trailer-7`/`demo-trip-10482` — as `demoPtiToday`'s equipment option, so the two fixtures read as one demo fleet).
- `src/pti/pti-demo-fixtures.test.ts` (new) — validates `demoPtiHistory()` against the real `ptiHistoryRowSchema`, asserts it's non-empty, and asserts the equipment identity matches `demoPtiToday()`.
- `src/pti/use-pti.ts` — `usePtiHistory`'s demo branch: `inspections: []` → `inspections: demoPtiHistory()` (task 7 / M-40).

## TESTS

- `role-navigation.test.ts` — "lands the dispatcher on Dispatch (operations)…" and "follows the tab bar's actual left-to-right order…" reddened when `initialTabForRole` was forced to always return `'today'`. Restored, green.
- `demo-workflow.test.ts` — "M-35: pluralizes 'vehicle' AND 'needs' together…" reddened when the grammar fix was reverted (got "1 vehicle still need evidence…", wanted "…still needs…"). Restored, green.
- `demo-overrides.test.ts` — "lets confirm-workflow see a signature committed earlier in the SAME tick" and "readLoad merges the override…without mutating it" both reddened when `DemoLoadOverridesStore.readLoad` was broken to ignore overrides (`return { ...base }`) — the confirm call threw the exact old refusal, "2 vehicles still need evidence before this load can advance." Restored, green.
- `fixtures.test.ts` — "grants messages.view to exactly the two roles the Inbox tab is visible to" reddened when `demoProfile`'s capabilities were reverted to `[]`. "answers the COD demo load (BC-10491)…" reddened when `demoCodPrompt`'s `isCod` was hardcoded to `false`. Both restored, green.
- `pti-demo-fixtures.test.ts` — "returns at least one row…" and "shares its equipment identity with demoPtiToday…" both reddened when `demoPtiHistory()` was broken to return `[]`. Restored, green.
- `_layout.tsx` (M-19) and `index.tsx`'s `isReady` gate — no dedicated test: both are configuration/glue with no extractable pure decision (a static `screenOptions` value; a two-line not-ready guard around a `Redirect`), and screens/layouts are explicitly out of node-test reach per the task's own method note. Covered instead by `initialTabForRole`'s own thorough test suite (the actual decision logic) plus the documented, source-cited rationale for the `headerBackTitle` choice.

## GATES (apps/mobile, final run)

**typecheck** — clean, whole tree:
```
> @billingclerk/mobile@1.0.0 typecheck
> tsc --noEmit
(no output — 0 errors)
```

**vitest run** — 2 failing test files / 1 failing test, both OUTSIDE B2 ownership (siblings' in-progress edits — files under `src/screens/**` and `src/lib/expense-recovery.*`, neither owned by B2; re-ran 4 times over ~6 minutes, the failure set shrank from 5 files/15 tests down to these 2 and then held steady):
```
 FAIL  src/lib/expense-recovery.test.ts [ src/lib/expense-recovery.test.ts ]
 FAIL  src/screens/stop-closeout-screen.guard.test.ts > the COD gate > asks the server only on a COD load
 Test Files  2 failed | 154 passed (156)
      Tests  1 failed | 2667 passed (2668)
```
(`src/lib/expense-recovery.ts`, the file that test imports, does not currently exist on disk — a sibling appears to be mid-rename/move. `stop-closeout-screen.guard.test.ts` is a text guard reading `src/screens/stop-closeout-screen.tsx`, which a sibling is actively editing — its `enabled: Boolean(load?.isCod)` COD-gate line the guard pins had changed shape at last check.) All 87 tests in files B2 owns/touches pass individually and in the full run.

**lint** — clean, whole tree (0 errors):
```
> @billingclerk/mobile@1.0.0 lint
> eslint .

/Users/usaid/Developer/BillingClerk/apps/mobile/src/design/containers.test.ts
  4:1  warning  Import in body of module; reorder to top  import/first
  5:1  warning  Import in body of module; reorder to top  import/first

✖ 2 problems (0 errors, 2 warnings)
```
(Both warnings are pre-existing, in a file B2 does not own.) `npx eslint` targeted at every B2-owned/touched file individually: zero output (zero errors, zero warnings).

**check:loc** — one file over, not owned by B2:
```
> @billingclerk/mobile@1.0.0 check:loc
> node scripts/check-loc.mjs
src/screens/inspection-screen.tsx: 610 lines exceeds 600
```
`src/providers/app-provider.tsx` (B2-owned) was pushed to 626 lines by the M-32 fix; split the ref/store wiring into the new `use-demo-load-overrides.ts` to bring it back to 596. `inspection-screen.tsx` is under `src/screens/**`, explicitly out of B2's scope.

## SKIPPED

- **M-35's "server counterpart in the root repo."** The task named a specific target: "the ROOT repo server file that holds the string 'still need evidence' (grep `/Users/usaid/Developer/BillingClerk/src` -r)". Ran that grep exactly, plus broader variants (`still need`, `need evidence`, `vehicle...still need`, `1 vehicle`, `evidence before this load`, `can advance`, case-insensitive) across `/Users/usaid/Developer/BillingClerk/src` (the Next.js web app, distinct from `apps/mobile/src`) — zero matches for the buggy grammar anywhere outside `apps/mobile/src/domain/demo-workflow.ts` and `apps/mobile/src/domain/vehicle-progress.ts` (a doc-comment, not user copy). Read the actual server route the mobile app's `confirm-workflow` command hits (`src/app/api/mobile/v1/loads/[id]/workflow/route.ts`) end to end: its `inspection_missing` refusal is `"Complete the vehicle inspection before continuing."` — no vehicle count, no pluralization, not the same string or bug. Conclusion: the "1 vehicle still need evidence…" message is generated entirely client-side by the demo engine (`demo-workflow.ts`, fixed above); no live server ever produced this exact grammar bug. Not fixed elsewhere because there is nowhere else to fix — confirmed by measurement, not assumption, per the Iron Law.
- **Task 7's "read the durable PTI store in demo" (preferred over "at least one fixture row").** Read `pti-success-screen.tsx`'s flow (not owned, read-only): it calls `discardDraftIfFullySynced(type)` on the SAME success screen, before "View inspection history" is ever reachable — so by the time a tester could open history, the just-submitted draft has already been purged from `pti-repository.ts`'s local store by design. Reading the store from `usePtiHistory` would find nothing in the one scenario that matters, so it was a dead end measured before being attempted, not skipped for convenience. Used the explicitly-offered fallback instead: `demoPtiHistory()`, one fixture row sharing equipment identity with `demoPtiToday`.
- **Full-tree gate convergence timing.** Did not wait indefinitely for the 4 sibling builders to finish; re-ran the full suite 4 times over roughly 6 minutes as failures shrank from 15 tests/5 files to 1 test/2 files, then reported the final state truthfully rather than continuing to poll. Neither remaining failure is in a file B2 touched or owns.

## Verification method

For every fix with extractable pure logic (M-38, M-35, M-32, M-20/M-40, M-41, task 7), broke the fix by direct edit, ran the specific test, confirmed red (quoted above), reverted, confirmed green. M-19 has no pure logic to extract (a static `screenOptions` prop) — verified instead by reading `node_modules/expo-router/build/react-navigation/native-stack/types.d.ts` directly rather than guessing at option names, per the task's explicit instruction.
