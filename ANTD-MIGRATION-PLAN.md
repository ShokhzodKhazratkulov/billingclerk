# BillingClerk → Ant Design 6 Migration Plan — v2 (completed)

> **Execution update — 2026-08-13:** P0–P9 are implemented in the BillingClerk
> worktree. The final runtime uses Ant Design 6 behind `components/kit` for the
> desktop TMS, with the documented TMA, print-render-tree, and email-editor
> native carve-outs. The exact-zero guard replaces the original subset counter;
> `components/ui`, the design harness, and the retired Radix/Sonner/CVA/
> react-day-picker/TanStack-table/Leaflet/shadcn dependencies are removed.

> **Post-P9 visual-system amendment — 2026-08-13:** the completed desktop TMS
> audit supersedes BD-3 and BD-20's planned final geometry. Desktop product
> code now consumes official Ant Design glyphs through the typed semantic
> `components/kit/icons` facade; Phosphor remains only in the documented TMA
> and inspection carve-outs. `src/theme/geometry.ts` owns the 32/40/44-pixel
> control ladder and 16/20/24-pixel icon ladder, while canonical canvas,
> raised, sunken, header, and selected surfaces keep operational states
> distinct in both themes. The original decisions below remain as historical
> planning evidence.

> Prepared 2026-08-06 by Claude (Fable). v1 was attacked by a 3-lens adversarial panel
> (platform/SSR · migration-safety · house-law); v2 integrates all 4 BLOCKERs, 19 MAJORs,
> and the minors. Every count is a live measurement of main @ f5e3ca8 (#324) unless marked
> [corrected], in which case it is the panel's re-measurement.
> **Constraint honored: the real repo is untouched.** Execution happens in the isolated
> clone `/tmp/claude/billingclerk-antd` (branch `antd-migration-pilot` @ GitHub main)
> until the founder authorizes PRs.

---

## 0. Verified platform facts (2026-08-06)

| Fact | Value | Source |
|---|---|---|
| antd stable | **6.5.3** (2026-07-31); v6 GA since 2025-11-21 | npm registry |
| React 19 | native — v6 migration guide says REMOVE `v5-patch-for-react-19` | migration-v6 doc |
| SSR registry | `@ant-design/nextjs-registry` 1.3.0 — Next 16 (1.2.0) + antd 6 (1.3.0) | releases |
| CSS variables | **always on in v6** — `ThemeConfig.cssVar` is object-only `{prefix?, key?}`, no boolean; `hashed` defaults TRUE | context.d.ts (clone) |
| Tailwind v4 coexistence | official: `<StyleProvider layer>` + `@layer theme, base, antd, components, utilities;` declared before Tailwind import | compatible-style doc |
| Icons | `@ant-design/icons` NOT installed (BD-3 keeps Phosphor) | — |
| ProComponents | v6 line beta-only + perf regressions → **plain `Table` only** | issues #9307/#9432 |
| Whole-lib size | 447 KB gz tree-shakeable | bundlephobia |
| `zeroRuntime` | **NOT a viable fallback**: `dist/antd.css` = 1.0 MB, zero `@layer`, 45 hardcoded `#1677ff`, custom seeds stop applying. Emergency default-theme mode only, identity lost. Real #56020 fallback = pin extracted critical CSS. | measured in clone |
| Pilot baseline | `npm ci` + antd installed; `tsc --noEmit` GREEN; `next build` GREEN (needs `NODE_OPTIONS=--max-old-space-size=6144`, sandbox off — Turbopack spawns a port-binding worker) | measured |

## 1. What BillingClerk is (measured; panel-corrected)

- **19 routes**: 12 desktop TMS + 1 TMA + 3 print + 3 auth/public; 16 client / 3 server
  (`/agents` kill-switch `force-dynamic`, `/emails`, `/mcp/consent`). Client SPA in
  practice: 0 server actions, 156 API handlers, 69-file hooks dir, 171 invalidation sites.
  **Data layer untouched by this migration.**
- AppShell 599 LOC, imported per-page by 14 pages. Collapse state = `bc:sidebar` cookie
  read in a lazy `useState` initializer — deliberate no-flash design; the antd rewrite
  reads the cookie **server-side and passes it as a prop** (satisfies D-57 AND no-flash).
- Blast radius (importing files): Button 105 · sonner 75 (direct `from "sonner"` — there
  is NO house toast module today) · Badge 37 · Input 35 · Card 34 · `confirm()` 28 ·
  query-state 23 · Select 20 · DataTable 12 · DatePicker 12 · Dialog 11.
- DataTable = 1,020-LOC TanStack wrapper. Real API surface (parity contract, per panel):
  sorting+multi-sort priority badges+`aria-sort`, persisted visibility/sorting
  (`bc.table.<key>`, TanStack-shaped JSON), sub-rows, drag-scroll pan, row virtualization,
  mobile card-list fork (renders via TanStack `flexRender` — NOT portable as-is), CSV
  export with `meta.export` cents→dollars hooks, row selection + floating bulk-actions bar
  (billing uses it), controlled-sorting escape hatch (dispatch), global-filter fn (antd
  Table has none — pre-filter data), interactive-ancestor row-click exclusion,
  page-reset-on-shrink, mobile page-size clamp.
- Icons Phosphor 133 files · charts **recharts 8 files** [corrected: incl.
  customers-section, stat-card, app/page] · cmdk palette LIVE (transitively ships radix —
  see BD-16) · dnd-kit 6 files · signature-pad canvas · `LogisticsMap.tsx` is DEAD
  (0 importers) [corrected] — delete with `leaflet`+`react-leaflet` in P9.
- **Ingestion family** [panel BLOCKER — was missing]: `ingestion-sidebar.tsx` 436 +
  `ingestion/` (load-review-form 577, capture-panel, vehicle-fields, payment-terms-field)
  = 1,336 LOC, RHF+zod, mounted globally from app-shell, command-palette,
  dispatch-week-board, providers. Broker-combobox's ONLY consumer is here.
- Styling: Tailwind v4 CSS-first, 1,120-LOC globals.css, oklch tokens with WCAG-annotated
  contrast comments, whisper-chroma neutrals (C 0.003–0.005 H250 — anti-gray-soup
  decision), 17px root, next-themes class strategy, dark = real re-derivation (near-white
  primary). `--primary-hover` is **darker** blue-700 (antd derives hover LIGHTER — must
  override). `data-slot` CSS is **desktop-wide**, not TMA-only [corrected]: card shadow
  (`[data-slot="card"]`), zebra (`[data-slot="table-body"]`, owner-override 2026-07-07).
- House z-ladder (defect-guards-enforced, C-3): overlay 50 · filter 60 · drawer 100/101 ·
  inline-picker 120 · date-picker 130 · confirm 150. antd default `zIndexPopupBase` 1000.
- Tests: 544 vitest node-env files (no UI rendering); 29 Playwright specs, 247 getByRole /
  85 getByText; 4 table behavior specs assert TanStack DOM (single `<table>`, aria-hidden
  spacer rows, `data-slot="table-container"`) → antd Table = **spec rewrites, not repairs**.
- TMA imports `@/components/ui/button` in 3 files; its identity rides
  `.tma-root [data-slot="button"][data-variant]` CSS. Print pages import ui/button,
  dropdown-menu, query-state, copy-button, sonner.

## 2. Scope decisions (BD-#; founder may veto async)

| # | Decision |
|---|---|
| BD-1 | antd 6.5.3 = only widget substrate for desktop TMS web app at end state. radix wrappers + react-day-picker + CVA deleted in P9 **per the enumerated legacy list** (BD-14), with TMA/print carve-outs (BD-17/BD-18). |
| BD-2 | antd never enters: TMA tree, the `.print-document` **render trees** (scoped down from v1: the print ROUTES' screen chrome DOES migrate — invoice page in P3, statement page in P4), Expo mobile, email rich-text editor internals. |
| BD-3 | Icons stay Phosphor (133 files). antd internal glyphs remain antd's. |
| BD-4 | Charts stay recharts (**8 files**), inside antd Cards; they read semantic CSS vars which survive (§4). |
| BD-5 | TanStack Query + hooks + RHF untouched. **antd Form engine banned** (eslint `no-restricted-imports` on `antd` Form export from P0). antd inputs = controlled leaf controls via RHF `Controller` / `useState`, wired through adapted house `Field`. |
| BD-6 | Tailwind stays for **layout only**; color/type/border/shadow utilities banned on migrated screens (eslint-guarded). Full-Tailwind-kill = post-P9 founder decision. |
| BD-7 | Toast: **P0 codemods all 75 `from "sonner"` imports to `@/components/kit/toast`**, which initially DELEGATES TO SONNER (zero visual change). Backend flips to antd `App` in ONE commit (P8), sonner deleted P9. Adapter contract: `success/error/info/warning`, options `{description, action, duration}` → antd `notification` (message has no action buttons), **module-singleton capture** of the App instance at mount (providers.tsx QueryCache `onError` calls toast OUTSIDE React — static antd `message` would warn "Static function can not consume context" and fail gate 7). Position: current sonner is **top-right** [corrected] — antd topRight matches. |
| BD-8 | `confirm()` promise API preserved; reimplemented over `App.useApp().modal.confirm` behind the same signature (28 importers unchanged). §3 lists ConfirmProvider as *reimplemented*, not unchanged. |
| BD-9 | **Table ruling (OPEN — §8.1, the biggest single decision):** recommended = DataTable v2 as a **kit module directory** `kit/data-table/` (core/columns-adapter/chooser/mobile-fork/persist) over antd `<Table>`, honestly sized as a REBUILD with the §1 parity list as named acceptance items, per-consumer **persistence-compat fixture tests** (today's stored `bc.table.<key>` JSON must yield identical hidden-cols+sort in v2 — id-stable column translation; added to gate 3). Alternative the founder may pick: keep TanStack engine + restyle with antd cssVar tokens (cheaper, but the app's tables never become antd — weaker reading of the goal). Consequences if recommended path: P9 removes `@tanstack/react-table`+`react-virtual`, amends ENGINEERING_STANDARDS locked-stack line + `NO_BARE_TABLE` eslint message text (scheduled P9 work, since plan docs live in-repo). mytrux table laws apply (numeric `scroll.x`, `tableLayout="fixed"`, `pagination` ALWAYS explicit — antd defaults to pageSize 10, a C-15 silent-truncation trap on money tables). |
| BD-10 | Dark theme = static re-derivation, **not runtime JS switch** (panel BLOCKER fix — see §3): both themes generated from `src/theme/tokens.ts`; dark ships as build-time CSS-var overrides under `.dark`. |
| BD-11 | antd `fontSize: 15` (17px root × text-sm ≈ 14.9px — math verified by panel). |
| BD-12 | antd DatePicker (dayjs) replaces react-day-picker/house pickers (12 files). dayjs display-only; eslint-banned outside the picker adapter; `date-utils.ts` stays day-math authority. |
| BD-13 | Family-by-family in the clone; PR-shaped commit stacks; nothing merges until founder authorizes. |
| BD-14 | Burndown = count of files importing an **enumerated legacy-file list** (the 22 radix wrappers + sonner + react-day-picker paths), baseline measured at P0, ratcheted DOWN in a guard test whose baseline lives in a **data file updated in the same PR** (revert-friendly — see §10). Keep-list (`signature-pad`, `data-table-persist`, `copy-button`, `info-hint`, `page-header`, `query-state`, `field`) moves to `kit/` at P0 so "→ 0" is reachable. TMA exemption per BD-17. |
| BD-15 | e2e: role/name selectors are the contract; per-phase spec work **including full rewrites of the 4 table specs** (antd DOM: two `<table>`s in sticky mode, rc-virtual-list div body — assertions redefined in P1, BEFORE they're called the parity contract). axe parity per phase. `data-slot` selectors: desktop-wide CSS + TMA — audited per phase, not assumed TMA-only [corrected]. |
| BD-16 | cmdk palette: kept (LIVE, memory law), **but** its container is the radix Dialog wrapper → palette re-hosts on antd Modal in P7 (chrome polish window), and cmdk's transitive `@radix-ui/react-dialog` dep is ACCEPTED in the end-state bundle (documented exception to BD-1). |
| BD-17 | TMA: fork a TMA-local Button preserving `data-slot="button"`/`data-variant` emission (its CSS contract), repoint the 3 TMA imports in P8, exempt `src/components/tma/**` from burndown denominator. |
| BD-18 | Print: `invoice-document`'s `copy-button` import localized to kit copy-button (kept); print pages' screen chrome migrates with their families (P3/P4); `.print-document` trees stay raw HTML. |
| BD-19 | **Zebra striping is PORTED, not killed** [reverses v1 — owner override 2026-07-07 is law]: DataTable v2 `rowClassName` striping with the same `--muted` mix, both themes. |
| BD-20 | **Button mapping law** (single source, kit adapter `kit/button.tsx`, lands P0, product code migrates to it per family): house `default→type="primary"`, `destructive→color="danger" variant="filled"` (tinted, NOT `danger` solid), `outline→variant="outlined"`, `secondary→color="default" variant="filled"`, `ghost→variant="text"`, `link→variant="link"`. Sizes: house xs24/sm28/def32/lg36 + 4 icon squares vs antd 24/32/40 → adapter exposes house size names, maps to nearest antd size + `controlHeight` component tokens for 28/36; icon squares via `icon`-only + explicit width tokens; 44px hit-slop pseudo ported into adapter CSS. `asChild` (~19 sites): no antd Slot — adapter provides `href` pass-through for anchor cases; remaining composition sites restructured per family (budgeted). `isLoading`: adapter keeps width-preserving overlay spinner (antd `loading` shifts layout — rejected). |
| BD-21 | **z-index law** (panel BLOCKER fix; Opus-corrected): global `zIndexPopupBase: 150` in both configs — Modal/confirm = base (150), dialog surface = base+10, popups/tooltips/dropdowns derive above it; `Drawer: { zIndexPopup: 100 }` (verified-real component token). `components.Modal.zIndexPopup` is a **no-op in 6.5.3** (emits an unconsumed var) — never use it. Never 1000. Sequencing rule: **no legacy radix overlay may be spawnable from inside an antd surface in the same phase** — where unavoidable, that radix transient's z is raised in the same commit. C-3 defect-guard extended to scan `components/kit/**`. Mixed-overlay smoke (radix popover inside antd Drawer) added to gate 5. |

## 3. Target architecture (v2 — SSR-stable theming)

**The panel's #1 BLOCKER:** `resolvedTheme`-driven ConfigProvider = light-flash + hydration
mismatch for dark users (next-themes returns `undefined` on SSR). Fix — the theme never
switches in JS:

```
src/theme/tokens.ts            ← single source: house constants (from globals.css values)
                                  exports lightConfig + darkConfig (ThemeConfig objects)
scripts/generate-antd-dark.ts  ← build-time: SSR-renders a COVERAGE HARNESS of every antd
                                  component we use under StyleProvider+ConfigProvider,
                                  once per theme (both cssVar key 'bc', hashed:false),
                                  extractStyle() both, diff the `.bc*` var blocks, emit
                                  src/app/antd-dark.css with selectors rewritten
                                  `.bc` → `.dark .bc, .dark.bc` (alias tokens) and
                                  `.bc.ant-<comp>` → `.dark .bc.ant-<comp>` (component
                                  tokens; 0,3,0 beats order-dependent ties). UNLAYERED.
                                  Committed-generated + byte-drift test (house TMA pattern).
ConfigProvider theme={lightConfig}   ← SSR-STABLE, identical server+client, all renders
cssVar: { key: 'bc' }, hashed: false ← 'bc' is the SELECTOR class antd stamps on every
                                       component root; prefix stays default --ant-*
```

**Opus-verified against installed 6.5.3 (Chromium-measured), corrections baked in:**
antd attaches its CSS vars to the `.bc` class ON EVERY COMPONENT ROOT, not `:root` — a
plain `.dark{--ant-*}` sheet has zero effect (inheritance never beats own declarations);
the override needs `.dark .bc`-shaped selectors and must be UNLAYERED (antd's var blocks
are unlayered; a layered override loses). `getDesignToken()` returns only the 535 alias
tokens — component tokens are emitted by a separate path, hence the render-and-extract
generator. Three antd-baked constants (picker week-cell color, time-panel active bg,
image-preview close bg) are immune to tokens entirely → hand-maintained dark rules ride
in the generated file's footer. Exactly ONE ConfigProvider allowed (guard-tested): a
nested one without `cssVar.key` silently mints a second var scope the sheet won't cover.

First paint: next-themes' pre-hydration script sets `.dark` on `<html>`; the static
override sheet flips every `--ant-*` var before any JS runs. Zero flash, zero hydration
diff. P0 acceptance includes a dark-mode hard-navigation screencast-frame check.

```
src/app/layout.tsx (server)
├─ <head>: INLINE <style> `@layer theme, base, antd, components, utilities;`
│    (first-in-document guarantee — the registry injects `@layer antd{…}` style tags with
│     rc-priority -1000 which would otherwise DECLARE the order first and silently sink
│     antd below Tailwind base's `*{border-color}` rule; P0 smoke asserts computed
│     border-color of one antd control)
└─ AntdRegistry
   └─ providers.tsx (client)
      ├─ StyleProvider layer  ├─ ThemeProvider (next-themes, unchanged)
      ├─ ConfigProvider (lightConfig, SSR-stable) + App className="contents"
      │    (`display:contents` preserves the h-full chain; `.ant-app` re-anchors
      │     font-size/color app-wide → neutralized via App component tokens set to
      │     inherit — verified at P0 with wrapper MOUNTED; `component={false}` rejected:
      │     dev-warns under cssVar = gate-7 failure)
      ├─ toast singleton capture (BD-7) · QueryClientProvider
      ├─ ConfirmProvider (reimplemented over App modal — BD-8)
      └─ children
globals.css: same @layer order line FIRST, then @import "tailwindcss"; P9 removes
the retired `tw-animate-css` dependency after Ant owns desktop motion.
src/components/kit/  ← Tier-2: data-table/ (module dir — 600-LOC law), button, toast,
                       confirm, StatusChip, MoneyText, Field, QueryState, FilterBar,
                       PageScaffold + kept house files (BD-14 keep-list)
P9 removes the temporary `/design-harness` after its visual-comparison role is complete.
```

Status→color law: closed vocabulary on Tag presets (green=paid/completed/active/delivered ·
red=overdue/failed/violation · cyan=in_transit/processing · blue=committed ·
orange=attention/expiring · default=pending/draft); StatusChip single source; new status =
new BD row. Money: `formatUSD` (231 sites) untouched; MoneyText adopted in tables.

## 4. Token bridge (identity preservation — panel-hardened)

From `tokens.ts`, both configs:
- Light seeds: `colorPrimary #2563eb`, **`colorPrimaryHover #1d4ed8` + `colorPrimaryActive`
  explicitly set** (house hover is DARKER; antd derives lighter — silent identity flip
  otherwise), success emerald-700 / warning amber-700 / error rose-line / info=primary,
  `borderRadius 10`, `fontSize 15`, Geist stack, `colorBgLayout` = house tinted canvas,
  `colorBgContainer` white, `colorBorder`/`colorBorderSecondary` = darker house borders.
- **Derived-neutral overrides** (whisper-chroma preservation): antd computes
  `colorFillSecondary/Tertiary/Quaternary`, `controlItemBg*`, `colorSplit`,
  `colorBgTextHover` as pure-gray alpha blends — each is explicitly overridden with the
  H250-tinted equivalents so hover/fill surfaces don't regress to flat gray.
- Dark config: from the measured `.dark` block (near-white primary + dark-ink text-on-
  primary, `#060708` canvas, lighter-container elevation, 22%/30% translucent borders,
  desaturated status colors) — NOT `darkAlgorithm`.
- Component tokens: Table (48px rows via cellPaddingBlock; **zebra via rowClassName —
  BD-19**; `pagination` explicit everywhere), Form (`itemMarginBottom 20`, vertical),
  Drawer (480; `zIndexPopup: 100`), global `zIndexPopupBase: 150` (BD-21 — Modal rides
  it; its component token is a 6.5.3 no-op), Menu/Layout (chrome from `--sidebar` family),
  **Card (`boxShadow` = house `--shadow-card`**, set per-theme — component-scoped var
  needs the 0,3,0 dark selector; antd Card defaults to none and the `[data-slot="card"]`
  rule stops matching from P1). Dark config also sets `boxShadow/Secondary/Tertiary`
  explicitly — antd won't re-derive elevation for dark on its own.
- Semantic bridge vars stay alive for recharts/TMA: status trios, money pair, chart-1..8.

## 5. Phases (strangler; inventory re-derived BY IMPORTERS [panel fix])

**P0 — Foundation (zero user-visible change).** §3 wiring · tokens.ts + dark-vars
generator + drift test · kit skeletons incl. Button adapter (BD-20) + toast adapter
**with the 75-file import codemod (delegating to sonner)** · keep-list moves to kit/ ·
`/design-harness` · burndown guard (data-file baseline) + eslint machinery (legacy-import
bans scaffold, antd Form ban, dayjs ban, deprecated-prop bans: `middle`→`medium`,
`fixed:'left'/'right'`→`'start'/'end'`, Tag `bordered`→`variant`) · **z-index tokens
(BD-21) + C-3 guard extension**. Acceptance: prod-build SSR smoke — zero style flash on
`/login` + `/dispatch` **in BOTH themes incl. dark hard-navigation** (#56020 + panel
BLOCKER 1); layer-order computed-style assertion; App-wrapper typography-inheritance
check; bundle: record the **one-time antd-core adoption cost** per route (gate 8 baseline);
all existing e2e green.

**P1 — Chrome + pilot family.** AppShell → antd Layout/Menu/Drawer (hasSider verified on
raw SSR HTML — D-58; collapse cookie read SERVER-SIDE → prop [panel fix]; palette mount,
OfflineBanner, org/theme controls preserved). Pilot = **/jobs + /compliance** on
DataTable v2 (if §8.1 confirms) — persistence-compat fixtures + the 4 table-spec REWRITES
defined here. Founder look-and-feel checkpoint.

**P2 — Dispatch + Ingestion** [panel BLOCKER fix: ingestion was unscheduled]:
dispatch-board 741 (split budget — LOC law) + kanban/week boards (dnd-kit stays) +
load-drawer → antd Drawer + filter-bar → kit + **ingestion family (sidebar 436,
load-review-form 577 w/ RHF Controllers, capture/vehicle/payment-terms, broker-combobox →
antd AutoComplete keeping discrete-onSelect)**. BD-21 sequencing rule bites here first:
pickers opening inside the antd Drawer must be antd pickers or z-raised in-commit.

**P3 — Billing/AR** (money): billing-view 527 + billing-columns 631 (split budget) +
payments-board + dialogs + bulk-actions bar parity + **invoice print PAGE chrome (BD-18)**.
MoneyText everywhere. Adversarial review mandatory.

**P4 — Settlements + Drivers** (money): settlements-section 585 + deduction-manager +
history + **statement print PAGE chrome** + drivers 407 + profile/documents/telegram/dot.
Adversarial review mandatory.

**P5 — Customers + Reports**: contact-book 455, customers-section 635 (split budget),
broker-loads-table, reports/page.tsx 901 → **mandatory split ≤600** + 8 recharts surfaces
re-hosted in antd Cards. Adversarial review (money aggregation) [panel: was missing].

**P6 — Email workspace** (17 files/4,139 LOC): chrome → antd; editor internals untouched.

**P7 — Dashboard + Settings + Agents**: dashboard 564 + lazy charts, settings 13 files,
agents queue 1,143 + legacy inbox (server kill-switch fork untouched), **palette re-host
on antd Modal (BD-16)**. Adversarial review on agents money queue [panel: was missing].

**P8 — Auth/public + system states + toast flip**: login/accept-invite/mcp-consent,
error/not-found/skeletons, OfflineBanner, onboarding · **TMA-local Button fork + repoint
(BD-17)** · **toast backend flip sonner→antd App in one commit** (BD-7).

**P9 — Demolition + final acceptance**: delete enumerated legacy list + `radix-ui`,
react-day-picker, sonner, CVA, tw-animate-css, dead files (breadcrumb, combobox,
**LogisticsMap + leaflet + react-leaflet** [corrected]), TanStack table deps (if §8.1);
burndown → 0 (keep-list + TMA exemption already out of denominator); globals.css slimmed
(zebra rule dies HERE, replaced by kit striping since P1); **ENGINEERING_STANDARDS
locked-stack amendment + NO_BARE_TABLE message text** (in-repo doc changes, land with the
final PR); full sweep 19 routes × light/dark × desktop/390 + axe + bundle report + full
e2e + founder walkthrough.

Sequencing rules: unchanged from mytrux (no phase before prior gates; ambiguity → smallest
antd-native default + BD row; every phase records burndown + deletions + gate outputs).
**Freeze rule [panel]: while a money family (P3/P4/P5/P7) is in its post-merge smoke
window, no later phase starts.**

## 6. Gates (every phase, in the clone)

1. `tsc --noEmit` · 2. `next build` (C-8 gate; 6144 heap) · 3. `npm test` incl. burndown
guard + **persistence-compat fixtures** · 4. eslint (all new bans) · 5. Playwright: family
specs + axe + theme-toggle + **mixed-overlay z-smoke** · 6. Visual smoke light+dark vs
pre-migration captures (layout parity) · 7. Console smoke: zero errors/warnings
(antd deprecations + static-context warnings = failures) · 8. Bundle: per-route first-load
delta vs PREVIOUS phase, with the P0 antd-core adoption cost recorded once and excluded
from the 15% rule; absolute per-route ceiling tracked [panel fix — v1's gate blocked its
own P0/P1] · 9. **DEFECT_LOG: re-read Part 1 class headings each phase** (AGENTS.md
forbids hardcoded checklists [panel]); standing migration lenses: C-3 (z-ladder), C-10
(mixed overlay trees swallow Escape), C-15 (library defaults silently disable features —
e.g. antd pagination default 10 truncating money tables), C-14 (guards scanning the wrong
runtime), plus C-2/C-4/C-5/C-8. New bugs → log rows.
**Post-merge (once founder authorizes merging any phase): deploy + self-smoke the real
user journey on the deployed build — ENGINEERING_STANDARDS ritual step 6 applies per
phase, not once at P9** [panel fix].

**Gatekeep protocol (founder directive 2026-08-06: Fable 5 gatekeeps the highest quality
bar).** No builder report is accepted on faith — Iron Law applies to agent claims exactly
as to code: (1) Fable re-runs gates 1–4 itself in the worktree, never trusts pasted
output; (2) Fable reads the full diff of every phase before merge (kit and money surfaces
line-by-line; mechanical consumer swaps sampled ≥30%); (3) every visual/SSR claim is
re-measured by Fable against a running prod build (screenshot or DOM probe, not builder
say-so); (4) money families additionally pass an independent Opus adversarial review;
findings adjudicated by measurement, not vote; (5) a phase that fails any re-check goes
back to its builder with the evidence — Fable never patches builder work silently;
(6) merge commits are authored by Fable only after 1–5 are green.

## 7. Risk register (v2)

| Risk | Mitigation |
|---|---|
| SSR dark flash / hydration mismatch | §3 static `.dark` var overrides; SSR-stable ConfigProvider; dark hard-nav screencast gate at P0. |
| Layer-order silent inversion | Inline first-in-head declaration + computed-style assertion (P0). |
| z-ladder collision (C-3 replay) | BD-21 tokens + sequencing rule + extended guard + mixed-overlay smoke. |
| e2e churn | BD-15: table specs = budgeted rewrites (P1); role/name repairs per family; axe per phase. |
| Bundle growth | Gate 8 (adoption cost separated); no ProComponents/antd-icons; tree-shaking. |
| DataTable parity | BD-9 named parity list + persistence-compat fixtures + pilot-family proof before money screens. |
| Identity regression (hover direction, whisper chroma, card shadow, zebra) | §4 explicit overrides + BD-19 + design-harness side-by-side at P0/P1. |
| Two toast systems | BD-7: one import path from P0 (delegating), single flip commit P8. |
| Form-engine drift / dayjs leakage | BD-5/BD-12 eslint bans from P0. |
| Money regressions | MoneyText + untouched formatUSD; adversarial review P3/P4/P5/P7; e2e money assertions. |
| Clone volatility (/tmp cleared on reboot) | **Open ruling §8.5**: push `antd-migration-pilot` to origin as a branch after each phase gate (a branch push is not a merge; flagged because the standing constraint says "don't touch the repo"). Until ruled: git-bundle snapshots after each phase. |
| Turbopack build in sandbox | Build gates run with sandbox off (port-binding worker) + 6144 heap — environment fact, documented. |

## 8. Founder rulings

1. **Table engine (BD-9) — RULED 2026-08-06: DataTable v2 rebuilds on antd `Table`.**
   Full parity list from §1 is the acceptance contract; per-consumer persistence-compat
   fixtures mandatory; P9 removes `@tanstack/react-table`+`react-virtual` and amends the
   ENGINEERING_STANDARDS locked-stack line + `NO_BARE_TABLE` message text.
2. **Execution model — RULED 2026-08-06: parallel agent army.** Sequential backbone
   P0 → P1 (kit + chrome — every family depends on them), then **P2–P8 build in parallel,
   one builder per phase, each in its own git worktree of the clone** (worktrees of
   `/tmp/claude/billingclerk-antd`, never the real repo). Collision analysis: family
   phases are file-disjoint; shared-file risks are the kit (frozen after P1 — kit changes
   during the wave are ADDITIVE-only via the mytrux layer-ownership rule) and
   `antd-migration-baseline.json` (every phase lowers it — resolved by RECOUNT at each
   merge, not manual pick). Merges land sequentially P2→P8, each re-gated (§6) after
   rebase; clean-rebase ≠ correct-merge — gates rerun per merge. Money families (P3/P4/
   P5/P7) each get an Opus adversarial review before merging. Builders = Sonnet 5 direct
   agents (resumable on stall); review fan-outs = Workflow panels; Fable gatekeeps merges.
3. **BD-6 end-state** — OPEN: hybrid (Tailwind layout stays; default) vs eventual full antd-native.
4. **P1 look-and-feel checkpoint** — chrome + pilot family sign-off before the parallel
   wave launches (OPEN).
5. **Merge policy** — sequential PRs under autonomous-merge grant (default; money families
   still get adversarial review + founder-visible checkpoints) vs long-lived branch (OPEN).
6. **Pilot-branch push to origin** (backup vs strict repo-untouched reading) (OPEN).
7. Toast behavior detail: antd notification topRight ≈ current sonner top-right — approve
   exact placement/duration mapping in P0 harness review (OPEN).

## 9. Rollback (new section [panel])

- Guard baselines (burndown count, eslint ban scope) live in **data files changed in the
  same PR as the phase** — reverting a phase = `git revert` of the stack reverts the
  baselines with it; CI stays green through the revert.
- Phase revert recipe: revert the family's commit stack → burndown baseline auto-restores →
  legacy imports legal again in that directory → e2e specs for the family revert with it.
- The kit and theme layer (P0) are additive and never reverted by family rollbacks.
- Emergency visual fallback is NOT `zeroRuntime` (§0) — it is reverting the family PR.

## 10. Execution status

- ✅ P0 foundation: SSR registry, static light/dark token bridge, kit boundaries, toast,
  confirm, z-index law, and parser/render contrast guards.
- ✅ P1–P8 consumers: shared shell, Ant Table DataTable, dispatch/ingestion, billing,
  settlements/drivers, customers/reports, email, dashboard/settings/agents, auth/system.
- ✅ P9 demolition: exact-zero legacy import/dependency guard; retired wrapper directory,
  design harness, dead map, and legacy packages deleted; mandatory reports/dispatch/
  billing/customers LOC splits completed.
- ✅ Installed Ant 6 CSS extraction measures default and semantic Tags in light/dark on
  container and elevated/Drawer surfaces; the weakest pair is above WCAG AA.
- ▶ Final acceptance outputs (type/lint/tests/build/browser sweep) are recorded by the
  executing change/PR, not duplicated as permanently stale claims in this plan.
