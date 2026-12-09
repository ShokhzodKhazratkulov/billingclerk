# Frontend UI/UX Audit — BillingClerk vs Top Enterprise B2B SaaS

**Date:** 2026-07-02 · **Benchmark bar:** Linear, Stripe Dashboard, Datadog, Retool, Attio
**Method:** 10 parallel review agents, one per dimension, 204 file reads, every claim cited to file:line.

## Verdict

**Not yet at top enterprise B2B SaaS level. Overall: C+/B-.**
Foundations are genuinely strong — some pieces (color token system, optimistic updates, command palette) would survive a Linear-grade audit. But enterprise-defining layers are missing in clusters: dark mode is dead code, no entity has a URL, tables lack selection/virtualization, forms have no inline validation, the app is desktop-only, admin UI is not role-gated, and a product named BillingClerk produces no invoice PDF.

## Scorecard

| # | Dimension | Grade | One-line verdict |
|---|-----------|-------|------------------|
| 1 | Design system / tokens | **B-** | Top-tier color tokens; typography/elevation/motion untokenized; dark mode unwired |
| 2 | Component kit | **C+** | 13 good primitives but ~half the needed catalog; 84 raw hand-styled buttons vs 4 files using Button |
| 3 | Navigation / IA | **B-** | Real ⌘K + URL filters on 2 core screens; zero entity URLs anywhere |
| 4 | Data tables | **C+** | Good DataTable fundamentals; no selection/bulk/virtualization/column-filters; flagship dispatch table bypasses it |
| 5 | Forms / validation | **C+** | Linear-class optimistic saves; zero inline field errors, no dirty guard, no pending state on flagship submit |
| 6 | Feedback states | **B** | Best dimension — triad everywhere, undo toasts; dashboard shows fake $0.00 while loading |
| 7 | A11y / keyboard | **B-** | Recent pass real (traps, SR announcements, measured contrast); no reduced-motion, 2-shortcut keyboard model |
| 8 | Responsive / mobile | **D** | Desktop-only; structurally broken at 375px; "owner checks phone" persona unserved |
| 9 | Polish / micro-interactions | **B-** | Deliberate craft inside app; login page different visual dialect; no motion tokens; 2 icon libraries |
| 10 | Enterprise table-stakes | **C+** | Team mgmt + audit trail exist; no RBAC-gated UI, no invoice PDF, no QBO connect UI, no notification center, no onboarding |

## Already at top-tier (keep)

- Semantic oklch color token system with measured WCAG ratios documented inline (`src/app/globals.css`) — Linear-grade rigor, zero raw palette leakage in the entire app
- Optimistic updates with rollback + "Saved — Undo" toasts, implemented once in the shared hook (`src/lib/hooks/use-loads.ts:437-467`)
- Real ⌘K command palette with entity search (`src/components/command-palette.tsx`)
- Centralized loading/error/empty triad (`src/components/ui/query-state.tsx`) applied to every table surface
- Focus traps + full dialog contract on hand-rolled drawers; kanban screen-reader announcements
- Cents-aware CSV export with RFC-4180 escaping (`src/components/ui/data-table.tsx`)

## Gap clusters, buyer-impact order

| Cluster | Why it kills enterprise evaluation | Effort |
|---|---|---|
| Mobile navigation | App structurally broken on any phone — first screen fails | Medium: sheet sidebar + responsive padding + drawer→fullscreen |
| Entity URLs | Can't Slack-link a load/invoice; back button useless | Medium: `[id]` routes or `?load=` drawer-in-URL |
| Invoice PDF/print | Core artifact of a billing product doesn't exist | Medium |
| Role-gated UI + session expiry | Security-literate buyer finds in 10 min | Small |
| Dashboard loading state (fake $0.00) | Landing page lies during every cold load | Small — pattern already exists in repo |
| Dark mode | Tokens 100% ready, zero wiring — cheapest visible win | Small: ThemeProvider + toggle + QA pass |
| Reduced motion | One-line `<MotionConfig reducedMotion="user">` | Trivial |
| Kit adoption (84 raw buttons, native selects/dates) | Death by a thousand drift cuts | Large, mechanical |
| Table tier: selection/bulk/virtualization | Fails diligence at 5k loads | Large |
| QBO connect UI, notification center, onboarding | Expected product surfaces, absent | Medium each |

---

# Per-dimension detail

Everything below is the raw reviewer output: grade, summary, strengths with evidence, gaps with the benchmark practice each one misses.

## Design system & visual foundation — Grade: B-

**Summary:** Color tokenization is genuinely top-tier: a semantic oklch token system (status roles, money-pos/neg, chart palette, WCAG-annotated contrast decisions) with zero raw Tailwind palette leakage anywhere in src — that part would survive a Linear-grade audit. But dark mode is a facade (full .dark token block exists, yet no ThemeProvider is mounted, no toggle exists, and app pages contain zero dark: variants), typography is only half-tokenized (40+ arbitrary pixel sizes like text-[11px]/text-[10px] scattered ad hoc), and there is no elevation/shadow or density token layer. It reads as an excellent color foundation bolted onto an otherwise default-Tailwind visual system.

### Strengths

- Semantic status-role token system with paired text/bg/fill steps (--success/--success-bg/--success-fill, warning, danger, info) explicitly designed so 'one token per meaning' and never re-picked per file — this is Datadog-class status-color semantics
  - Evidence: `src/app/globals.css:52-66`
- Domain-specific money tokens (--money-pos/--money-neg) aliasing the status roles, so +/- amounts have exactly one color source instead of scattered emerald/rose utilities
  - Evidence: `src/app/globals.css:67-70 and 22 usages of text-danger, 7 text-money-neg, 6 text-money-pos across src`
- Zero hardcoded Tailwind palette classes in the entire app — a grep for text|bg|border|ring-(red|blue|emerald|gray|...)-N across src/app and src/components returns 0 hits; all color flows through semantic tokens
  - Evidence: `grep across src/app + src/components (--include=*.tsx), 0 matches`
- WCAG contrast decisions are measured and documented inline in the token file: --muted-foreground darkened from 4.73:1 to 6.8:1 for opacity-modified call sites, --destructive tuned to 5.08:1, --ring alpha raised from 1.81:1 to 3.62:1, plus a documented deliberate exception for hairline borders — Linear-level token rigor
  - Evidence: `src/app/globals.css:22-46`
- 5-hue categorical data-viz palette (--chart-1..5) with a dark-mode variant that preserves the same hues at higher lightness instead of flattening to grayscale, consumed via CSS vars with hex fallbacks in chart components
  - Evidence: `src/app/globals.css:47-51, 202-208; src/components/ranked-bar.tsx:106; src/components/ar-aging-bar.tsx:37-40; src/components/sparkline.tsx:34-36`
- Numeric typography discipline for a money product: .num and .money-display utilities enforce tabular lining figures + right alignment so amounts share one numeric grid, plus body-wide font-feature-settings (cv02/cv03/cv04/cv11) matching Stripe/Linear's Inter tuning
  - Evidence: `src/app/globals.css:142-161`
- Radius scale derived from a single --radius token via calc multipliers (sm through 4xl), so corner rounding is systematized rather than per-component
  - Evidence: `src/app/globals.css:133-139`
- Component variants encode the token system with contrast rationale in comments — Badge status variants (bg-success-bg text-success etc.) and Button destructive variant explicitly cite the AA measurements that drove the pairing; buttons are compact (h-8 default, h-6 xs) with modern focus-visible ring treatment
  - Evidence: `src/components/ui/badge.tsx:17-25; src/components/ui/button.tsx:19-23, 27-37`
- Data density appropriate for an ops tool: table cells px-4 py-2.5 with h-10 text-xs uppercase-style headers, text-xs (213) + text-sm (188) dominate the app — comparable to Linear/Datadog table density
  - Evidence: `src/components/ui/table.tsx:73,86; size-usage grep across src`
- Clean font pipeline: Geist Sans + Geist Mono via next/font with CSS variables, antialiased, wired into --font-sans/--font-mono theme tokens with sensible fallback stacks
  - Evidence: `src/app/layout.tsx:6-14,29; src/app/globals.css:91-93`

### Gaps

- **[HIGH]** Dark mode is dead code: a complete .dark token block (globals.css:183-232) and @custom-variant dark (line 4) exist, but no ThemeProvider is ever mounted (src/app/providers.tsx wraps only QueryClient/Confirm/Toaster), there is no theme toggle anywhere including settings, sonner.tsx calls useTheme() from next-themes with no provider so it permanently returns 'system', and app pages contain 0 dark: variants (only 8 exist repo-wide, all inside copied shadcn ui files) — if the .dark class were ever applied, every page would be visually untested
  - *Benchmark:* Linear ships dark mode as the default theme with LCH-generated theme variants; Stripe Dashboard and Datadog both ship fully QA'd light/dark with a user-facing toggle and system-preference sync. A buyer toggling OS dark mode gets nothing here.
  - Evidence: `src/app/providers.tsx:33-40 (no ThemeProvider); src/components/ui/sonner.tsx:3-9 (useTheme without provider); grep 'dark:' in src/app = 0 hits`
- **[HIGH]** Typography scale is not tokenized below text-xs: 40+ arbitrary one-off sizes (text-[11px] x25, text-[10px] x12, text-[9px], text-[13px], text-[14px], text-[28px], text-[0.8rem]) are sprinkled through components with no @theme --text-* definitions, so the micro-label size that dense ops UIs live on is re-invented per file and can drift
  - *Benchmark:* Linear and Stripe define an explicit named type scale (e.g. micro/mini/small/regular/large with paired line-heights and weights) as tokens; Stripe's dashboard typography is a fixed ~6-step hierarchy, never arbitrary px values in components
  - Evidence: `size grep: 25x text-[11px], 12x text-[10px], 1x text-[9px]/[13px]/[14px]/[28px]/[0.8rem]; globals.css @theme has no --text-* entries`
- **[MEDIUM]** No elevation/shadow token system: components use default Tailwind shadows inconsistently (shadow-xs x29, shadow-xl x8, shadow-sm x7, shadow-2xl x3, shadow-lg x3) plus a one-off arbitrary shadow-[0_32px_64px_-16px_rgba(0,0,0,0.08)] on the login card, with no defined elevation ramp (surface/raised/overlay/modal) in @theme
  - *Benchmark:* Linear and Stripe define 3-4 named elevation levels as tokens tied to surface roles (card, popover, modal), so shadow choice is semantic, not per-component taste
  - Evidence: `shadow-usage grep; src/app/login/page.tsx:68`
- **[MEDIUM]** Login page breaks the system it sits in front of: rounded-[40px] arbitrary radius (system max is --radius-4xl = 26px), bespoke backdrop-blur-2xl glassmorphism card, and the custom shadow above — the first screen a buyer sees uses a different visual language than the product
  - *Benchmark:* Linear/Stripe login screens use the exact same token vocabulary as the app; no one-off radii or shadows
  - Evidence: `src/app/login/page.tsx:68`
- **[MEDIUM]** Semantic utility duplication and drift risk: .text-success/.text-warning/.text-danger are hand-written in @layer utilities (globals.css:164-167) while @theme --color-success etc. (lines 108-120) already generate identical text-success utilities — two definitions of the same class name, and the manual ones lack variant support (hover:, dark:) so behavior differs by which wins
  - *Benchmark:* Linear's token pipeline has a single generation path per token; shadcn/Tailwind v4 convention is @theme-only, never parallel handwritten utilities with the same names
  - Evidence: `src/app/globals.css:108-120 vs 162-167`
- **[MEDIUM]** No spacing/density token layer: raw Tailwind spacing utilities throughout with no --spacing customization or density scale (compact/comfortable), and no app-level layout tokens (page gutter, section gap, card padding), so density consistency depends on convention rather than tokens
  - *Benchmark:* Datadog and Retool expose density as a first-class system (user-switchable table density); Linear tokenizes layout rhythm (page padding, list row height) so every view aligns
  - Evidence: `globals.css @theme contains only color/font/radius tokens; table.tsx/card.tsx hardcode px-4/py-2.5/px-6/py-6`
- **[LOW]** --font-heading token is defined but pointless: it resolves to the identical stack as --font-sans and is used only twice in the codebase — there is no actual display/heading typographic differentiation, and heading hierarchy is improvised per page from font-semibold/font-bold + assorted sizes (text-lg x13, text-xl x10, text-2xl x7, text-3xl x3, text-[28px] x1)
  - *Benchmark:* Stripe's dashboard has a strict, recognizable heading ramp (one style per level, reused everywhere); Linear pairs a fixed weight+size+tracking per heading level as a component (PageTitle, SectionHeader)
  - Evidence: `src/app/globals.css:93; grep font-heading = 2 usages; size/weight usage counts`
- **[LOW]** Chart color fallbacks are manually duplicated hex literals in each chart component (#2563eb x4, #dc2626 x3, #d97706, #7c3aed, #71717a) — if a token value changes, five files of fallbacks silently desync, and LogisticsMap reads vars at module scope with hardcoded marker styling (white 3px border, rgba shadow) that ignores dark tokens entirely
  - *Benchmark:* Datadog centralizes its data-viz palette in one exported palette module consumed by every chart; no per-file hex fallbacks
  - Evidence: `src/components/ranked-bar.tsx:106; src/components/sparkline.tsx:34-36; src/components/LogisticsMap.tsx:35-41; src/components/ar-aging-bar.tsx:37-40`
- **[LOW]** The .num utility hardcodes text-align: right into a typography class (globals.css:153), coupling alignment to numeral formatting — any left-aligned tabular number (e.g. inline in a sentence) must fight the utility with an override
  - *Benchmark:* Stripe applies font-variant-numeric via a pure typographic token and handles column alignment at the table layer
  - Evidence: `src/app/globals.css:149-154`

<details><summary>Files examined (16)</summary>

- `/Users/usaidkhujaev/BillingClerk/src/app/globals.css`
- `/Users/usaidkhujaev/BillingClerk/src/app/layout.tsx`
- `/Users/usaidkhujaev/BillingClerk/postcss.config.mjs`
- `/Users/usaidkhujaev/BillingClerk/src/app/providers.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/button.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/badge.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/card.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/table.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/input.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/sonner.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/login/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ranked-bar.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/sparkline.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/LogisticsMap.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ar-aging-bar.tsx`
- `/Users/usaidkhujaev/BillingClerk/package.json`

</details>


## UI component kit coverage & quality — Grade: C+

**Summary:** The 13 primitives that exist in src/components/ui/ are genuinely well-built (current-generation shadcn with cva variants, documented AA contrast, promise-based confirm, a feature-rich DataTable), but the kit covers roughly 13 of the ~30 components an enterprise kit needs, and adoption is poor: Button is imported in only 4 files while 84 raw <button> elements are hand-styled across features, selects/date inputs are native, and drawers, dropdown menus, tabs, pagination, and empty states are each hand-rolled — some twice with diverging implementations. A design-literate buyer comparing against Linear/Stripe would see a strong foundation eroded by a thin catalog and inconsistent usage.

### Strengths

- Button primitive is top-tier: 6 variants and 8 sizes via cva, focus-visible ring, aria-invalid styling, aria-expanded states, active translate-y press affordance, asChild/Slot support, and a comment documenting measured AA contrast for the destructive variant
  - Evidence: `src/components/ui/button.tsx:8-45 (destructive contrast note at lines 20-23)`
- Badge ships semantic status variants (success/warning/error/info/neutral) with an explicit contrast-measurement comment (old pairing was 3.99:1 <AA, replaced with 5.88:1 tokens) — exactly the token discipline Stripe-class products have
  - Evidence: `src/components/ui/badge.tsx:16-26`
- DataTable is a real enterprise table primitive, not a toy: TanStack-backed sorting, global filter, pagination with range readout, column-visibility toggle, localStorage persistence per persistKey, sticky headers, and RFC-4180 CSV export with a meta.export hook that converts integer cents to dollars
  - Evidence: `src/components/ui/data-table.tsx:101-135, 213-239`
- Promise-based useConfirm() replaces browser confirm() with an accessible AlertDialog, correctly resolving false on Esc/overlay dismiss and de-stranding rapid double-triggers
  - Evidence: `src/components/ui/confirm.tsx:54-84`
- query-state.tsx centralizes the loading/error/empty triad — deterministic non-jittering TableSkeleton (role=status, aria-label), region-scoped QueryError with retry that keeps surrounding chrome usable, and a standard EmptyState
  - Evidence: `src/components/ui/query-state.tsx:27-121`
- Real ⌘K command palette on cmdk with lazy query-gated data (loads/brokers/drivers), grouped results, status badges, and a kbd-hint footer — a Linear-signature feature that actually exists
  - Evidence: `src/components/command-palette.tsx:53-216`
- A11y effort above internal-tool norm: useFocusTrap hook applied to both drawers, aria-pressed on segmented controls, sr-only close labels, keyboard nav (arrows/Enter/Esc) in the hand-rolled BrokerCombobox with role=listbox/option
  - Evidence: `src/lib/hooks/use-focus-trap.ts; src/components/ui/broker-combobox.tsx:87-98,127-135; src/components/ui/dialog.tsx:79`
- Dialog/AlertDialog/Card/Table are the current shadcn generation (data-slot attrs, container queries in CardHeader, entrance/exit animations, AlertDialog action/cancel composing Button variants via asChild)
  - Evidence: `src/components/ui/dialog.tsx:42-64; src/components/ui/card.tsx:23; src/components/ui/alert-dialog.tsx:150-176`
- Sonner toaster themed to design tokens with per-severity icons
  - Evidence: `src/components/ui/sonner.tsx:11-45`

### Gaps

- **[HIGH]** Kit adoption has collapsed: Button is imported by only 4 files while 84 raw <button> elements are hand-styled in feature code, producing drift (settings invite button uses hover:bg-primary/90 while Button's default variant is hover:bg-primary/80; disabled buttons at settings/page.tsx:325-326 are faked with cursor-not-allowed instead of disabled)
  - *Benchmark:* Linear and Stripe enforce a single Button primitive everywhere — variant drift is impossible because feature code cannot render a raw styled button; lint rules or design-system review gate it
  - Evidence: `grep counts: 84 raw <button> outside ui/ vs 4 Button imports; src/app/settings/page.tsx:31-41,102-116,325-328,519`
- **[HIGH]** No Select component — 14 native <select> elements styled ad hoc (member role picker, billing filter, dispatch page-size, DataTable page-size itself), which render OS-native popups that ignore the design system in dark mode and across platforms
  - *Benchmark:* Linear/Stripe/Attio use a styled listbox (Radix Select) with typeahead, keyboard nav, and token-consistent popover styling; a native select never appears in their products
  - Evidence: `src/app/settings/page.tsx:516,535; src/components/billing-view.tsx:182; src/components/ui/data-table.tsx:346-354`
- **[HIGH]** No date picker or date-range picker — every date input is native type="date" (billing filter, settlements period, reports range, load drawer, ingestion form), so date UX is browser chrome, not product chrome, and range selection is two disconnected inputs
  - *Benchmark:* Stripe Dashboard and Datadog ship calendar popovers with range selection, presets (Last 7/30 days, MTD), and keyboard entry — table-stakes for a billing/AR product whose core objects are dated invoices
  - Evidence: `src/components/billing-view.tsx:164; src/components/settlements-section.tsx:309-313; src/app/reports/page.tsx:529-531; src/components/load-drawer.tsx:181-183`
- **[HIGH]** No Drawer/Sheet primitive: two separate hand-rolled framer-motion slide-overs (LoadDrawer, DrillDownDrawer) each re-implement backdrop, Escape handling, and focus trap independently — duplicated ~250-400 LOC surfaces that can drift
  - *Benchmark:* Linear/Retool have one Sheet/Drawer primitive (Radix Dialog side variant) that every slide-over composes, guaranteeing identical motion, dismissal, and a11y
  - Evidence: `src/components/load-drawer.tsx:1-90 (391 LOC); src/components/drill-down-drawer.tsx:1-40 (250 LOC)`
- **[HIGH]** No DropdownMenu primitive — the account menu is a hand-rolled absolutely-positioned div with manual outside-click/Escape listeners; it has role=menu but no arrow-key navigation, no roving focus, no typeahead, and focus is not returned to the trigger on close
  - *Benchmark:* Radix DropdownMenu (standard in Linear/Stripe) provides full WAI-ARIA menu keyboard semantics for free; hand-rolled menus fail their accessibility bar
  - Evidence: `src/components/account-menu.tsx:22-95`
- **[MEDIUM]** No Tabs primitive — billing's Billing/Customers switcher and dispatch's Table/Board switcher are hand-rolled segmented buttons using aria-pressed instead of role=tablist/tab/tabpanel with arrow-key navigation; settings hand-rolls its own vertical tab list separately
  - *Benchmark:* Linear/Stripe use a single Tabs component (Radix Tabs) with correct tab semantics and a consistent selected treatment across every screen
  - Evidence: `src/components/billing-view.tsx:432-445; src/components/dispatch-board.tsx:338-355; src/app/settings/page.tsx:25-41`
- **[HIGH]** Missing entirely from the kit: Tooltip (no hover tooltips anywhere — only recharts chart tooltips and the click-to-open InfoHint; icon buttons rely on title= attributes at settings/page.tsx:544-548), Checkbox, Radio, Switch, Textarea, Label, Avatar (initials hand-rolled in account-menu.tsx:64-65), generic Skeleton, Progress, Slider, Breadcrumbs, Separator, ScrollArea, resizable panels, multi-select, and form field primitives (label+error+description composition)
  - *Benchmark:* This is roughly half the baseline shadcn/Radix catalog; Linear/Stripe/Datadog ship all of these — e.g. instant styled tooltips on every icon-only control instead of 500ms native title bubbles
  - Evidence: `ls src/components/ui/ (13 files); title= usage at src/app/settings/page.tsx:544,548,568; fake drawn checkbox in src/components/ui/data-table.tsx:376-378; native checkbox at src/app/reports/page.tsx:506`
- **[MEDIUM]** DataTable lacks row selection + bulk actions, server-side pagination/sorting, column resizing/pinning, and virtualization — its 'All' page size injects up to 100,000 rows into the DOM (data-table.tsx:90), and no virtual list library exists in the repo
  - *Benchmark:* Stripe/Datadog tables are server-paginated and virtualized with row selection and bulk actions; Attio adds column resize/pin — an AR table that freezes at a few thousand invoices fails enterprise diligence
  - Evidence: `src/components/ui/data-table.tsx:90-91,101-135; grep -i virtual over src returns nothing; package.json has no @tanstack/react-virtual`
- **[MEDIUM]** Duplicated primitives inside the codebase itself: two different EmptyState components with incompatible APIs (components/empty-state.tsx icon-circle version vs ui/query-state.tsx dashed-card version), and dispatch-board.tsx re-implements the entire pagination/controls bar that data-table.tsx already owns
  - *Benchmark:* Benchmark products have exactly one canonical implementation per pattern; duplicates are treated as design-system bugs
  - Evidence: `src/components/empty-state.tsx:9-32 vs src/components/ui/query-state.tsx:103-121; src/components/dispatch-board.tsx:459-494 vs src/components/ui/data-table.tsx:336-417`
- **[MEDIUM]** The kit's own components bypass the kit: DataTable's Columns/Export/Prev/Next controls are raw hand-styled <button>s instead of <Button variant="outline" size="sm">, and sort indicators are Unicode text glyphs (▲/▼/⇅) rather than icons
  - *Benchmark:* In Linear/Stripe kits, composite components are built from the primitives, so button styling changes propagate; sort carets are proper icon glyphs aligned to the type system
  - Evidence: `src/components/ui/data-table.tsx:95-99,360-363,388-394,399-414`
- **[MEDIUM]** No generic Combobox/autocomplete primitive — BrokerCombobox is a domain-specific one-off living in ui/, hand-rolled without combobox ARIA (no role=combobox, aria-expanded, or aria-activedescendant on the input), and dispatch-inline.tsx hand-rolls two more popover-pickers (DriverAssign, StatusChange) instead of composing a shared searchable-select
  - *Benchmark:* Linear's assignee/status pickers and Attio's record pickers are one reusable Command-in-Popover combobox primitive reused for every entity type, with full combobox ARIA
  - Evidence: `src/components/ui/broker-combobox.tsx:23-152 (input at 102-125 lacks combobox roles); src/components/dispatch-inline.tsx:29-70`
- **[LOW]** Popover and Command are used raw with inline utility-class styling at each call site (data-table column toggle, info-hint, dispatch-inline, command-palette each restyle Popover.Content/cmdk from scratch) — no ui/popover.tsx or ui/command.tsx wrapper to guarantee consistent shadow/radius/z-index
  - *Benchmark:* shadcn-convention products wrap every Radix primitive once so popover chrome is identical everywhere; here z-50 vs z-[60] and shadow-md vs shadow-xl already diverge between surfaces
  - Evidence: `src/components/ui/data-table.tsx:365; src/components/ui/info-hint.tsx:55; src/components/account-menu.tsx:74 (z-[60]); src/components/command-palette.tsx:98-103`
- **[MEDIUM]** Ingestion form duplicates the Input primitive's class string verbatim on raw <input>/<textarea> elements (at a different h-12 height) and load-drawer's Field re-implements input styling at h-10 — three input heights coexist with no size variant on ui/input.tsx
  - *Benchmark:* Stripe/Linear inputs come in defined sizes from one primitive; copy-pasted class strings are exactly what a component kit exists to prevent
  - Evidence: `src/components/ingestion/load-review-form.tsx:184-274; src/components/load-drawer.tsx:55-66; src/components/ui/input.tsx:11 (h-9, no size variants, no prefix/suffix slots)`
- **[LOW]** Button has no loading state (spinner + disabled) — async submit buttons across settings/billing show only a disabled opacity change or hand-rolled busy text
  - *Benchmark:* Stripe's button primitive ships isLoading with spinner and width preservation; every mutation button in their dashboard uses it
  - Evidence: `src/components/ui/button.tsx:47-68; src/app/settings/page.tsx:519 (busy ? 'Sending…' hand-rolled)`

<details><summary>Files examined (25)</summary>

- `/Users/usaidkhujaev/BillingClerk/src/components/ui/button.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/input.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/badge.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/card.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/dialog.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/alert-dialog.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/confirm.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/table.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/data-table.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/query-state.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/broker-combobox.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/info-hint.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/sonner.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/account-menu.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/command-palette.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/dispatch-board.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/billing-view.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/load-drawer.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/drill-down-drawer.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/dispatch-inline.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/empty-state.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/settings/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/reports/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ingestion/load-review-form.tsx`
- `/Users/usaidkhujaev/BillingClerk/package.json`

</details>


## Navigation & information architecture — Grade: B-

**Summary:** The navigation chrome is genuinely modern for a product this size: a real cmdk command palette with entity search, a collapsible sidebar with cookie-persisted width and Cmd+B, and URL-mirrored filter/tab/search state on the two core screens (dispatch, billing). What keeps it well short of Stripe/Linear parity is addressability depth: no entity in the system (load, invoice, driver, settlement, broker) has a URL — everything is drawer/inline state — so deep links, back-button, cross-entity navigation, and even the palette's own entity results degrade into approximations, and half the routes (settings, reports, drivers, settlements, customers) carry zero URL state. There is also no mobile navigation, no breadcrumbs/page-title convention, and no recents/favorites.

### Strengths

- Real global Cmd+K command palette built on cmdk, mounted once in the shell, searching pages plus live entities (loads, brokers, drivers) with lazy React Query fetching gated on open, keyboard hint footer, and status badges on load rows — this is the Linear-pattern nav primitive most B2B tools of this size lack entirely
  - Evidence: `src/components/command-palette.tsx:55-118 (palette + ⌘K listener at 60-69), src/components/app-shell.tsx:146 (mounted once per shell)`
- Collapsible sidebar done properly: 224px→64px icon rail, Cmd/Ctrl+B shortcut, choice persisted in a `bc:sidebar` cookie read lazily at first render so the rail paints at the correct width with no flash, icon-only mode gets title/aria-label tooltips
  - Evidence: `src/components/app-shell.tsx:41-71, 76-93, 98-127`
- URL-addressable filtered views on the two core operational screens: dispatch mirrors search (?q), triage tab (?view), table/board mode (?mode), and compound field filters (?f=JSON) into the query string with typed codecs that reject malformed params; billing mirrors ?q and ?tab. Clean-URL discipline (only non-default state appears) and replaceState so filter tweaks don't pollute Back — this is the Stripe filtered-list pattern
  - Evidence: `src/components/dispatch-board.tsx:110-126, src/components/billing-view.tsx:364-365, src/lib/hooks/use-url-state.ts:40-82`
- Palette entity results land on those same URL-state pages with the search pre-filled (load → /dispatch?q=<loadNumber>, broker → /billing?tab=customers&q=<name>), so palette and page search share one filter code path
  - Evidence: `src/components/command-palette.tsx:142-152, 180-183`
- Clear, opinionated IA: flat 7-item operational spine ordered by revenue cycle (Dispatch → Billing/AR → Settlements) with Settings visually quarantined at the bottom; active state uses startsWith matching with an exact-match exception for '/'; section nav lives only in the sidebar while the single top bar carries global utilities (search trigger, +New Load, account menu)
  - Evidence: `src/components/app-shell.tsx:31-39, 73-74, 116-127, 136-143`
- Header-level ops trust signal: an OpsStatusChip polls /api/status/ops every 60s and surfaces failed/pending jobs and last-QBO-sync freshness as a Datadog-style status light next to the palette trigger
  - Evidence: `src/components/app-shell.tsx:179-218`
- Saved views exist in one place: Reports supports named saved templates (field + filter configs) persisted via /api/report-templates
  - Evidence: `src/app/reports/page.tsx:126-128, 44`
- Dashboard is action-first with cross-navigation: Needs Attention exception cards and KPI tiles route to the relevant operational page
  - Evidence: `src/app/page.tsx:412, 424-427, 485`

### Gaps

- **[HIGH]** No entity-level URLs anywhere. There are zero dynamic routes ([id] segments) in src/app — a load opens as a drawer keyed by local useState (drawerLoadId), drivers are inline-edit rows, invoices/settlements have no detail surface with an address. You cannot share a link to a specific load, paste one into Slack, open one in a new tab, or bookmark one; refreshing closes the drawer; Back does not close it either since drawer state never enters history.
  - *Benchmark:* In Stripe every object is URL-addressable (/invoices/inv_123, /customers/cus_456) and the whole product hangs off that; Linear gives every issue a permanent short URL and its peek/side-panel still syncs to the URL. This is the single largest IA gap vs the benchmark set.
  - Evidence: `src/app/ has only static routes (billing, customers, dispatch, drivers, reports, settings, settlements — no [id] dirs); src/components/dispatch-board.tsx:94, 387, 503-505 (drawerLoadId is plain useState)`
- **[HIGH]** Command palette entity results can't actually target entities. Selecting a driver navigates to bare /drivers with no query/focus (go("/drivers")) — the user then re-finds the driver manually. Loads navigate via ?q=<loadNumber> text-search approximation rather than a canonical load URL, which breaks if the load has no loadNumber (falls back to customerName, matching many loads). Palette also fetches ALL loads/customers/drivers client-side and slices to 8 — no server-side search, no ranking, and matches beyond the pre-sliced 8 per group are silently unfindable.
  - *Benchmark:* Linear's Cmd+K resolves to the exact entity (issue) and navigates to its permanent URL; Stripe's global search is server-backed, ranked, and returns direct object links across the full dataset.
  - Evidence: `src/components/command-palette.tsx:197 (go("/drivers")), 142-146 (q fallback to customerName), 51-53 + 78-84 (MAX_RESULTS=8 pre-slice of client-fetched arrays)`
- **[HIGH]** No mobile/responsive navigation at all: the sidebar aside has no breakpoint classes — the 224px (or 64px) rail renders unconditionally on every viewport, there is no hamburger/Sheet drawer, and the top bar assumes desktop width. On a phone the app is effectively unusable for a dispatcher in a truck yard.
  - *Benchmark:* Linear, Stripe Dashboard, and Datadog all collapse primary nav into a slide-over/hamburger below ~768px; Stripe additionally ships a mobile app for the same IA.
  - Evidence: `src/components/app-shell.tsx:98-128 (no sm:/md:/lg: modifiers, no mobile menu component anywhere in the shell)`
- **[MEDIUM]** URL state stops at dispatch and billing. Settings tabs (profile/team/api) are useState only — you cannot link a teammate to Settings→Team or land on API keys after an OAuth redirect; Reports filters/field-selection are local state (only whole saved templates persist); drivers, settlements, and customers pages encode nothing. A refresh or shared link loses the user's place on 5 of 8 routes.
  - *Benchmark:* Stripe encodes every dashboard tab and filter in the URL (?tab=, full filter querystrings); Datadog serializes entire view state into shareable URLs and saved views on every list screen.
  - Evidence: `src/app/settings/page.tsx:586 (activeTab useState, no ?tab=), src/app/reports/page.tsx:119-128 (filters/selected/rows all local), grep shows useUrlState imported only by dispatch-board.tsx and billing-view.tsx`
- **[MEDIUM]** No breadcrumbs or consistent page-header system. The only 'breadcrumb' hit in the repo is a Sentry instrumentation comment. Page titles are ad hoc: Settings has an h1, Reports an h2, the dashboard has none at page level, and dispatch-board/billing-view render no h1/h2 page title at all — the user's only 'you are here' signal is the sidebar active state. Drill-down layers (dashboard → drill drawer → load) leave no trail.
  - *Benchmark:* Datadog shows a full breadcrumb trail on every screen; Stripe has a rigid PageHeader pattern (breadcrumb + title + primary actions) on every route; Linear shows team/project/view context in a persistent header.
  - Evidence: `grep -ri breadcrumb → only src/instrumentation-client.ts:30; src/app/settings/page.tsx:611 h1 vs src/app/reports/page.tsx:314 h2 vs none in dispatch-board.tsx/billing-view.tsx`
- **[MEDIUM]** Dashboard exception cards don't carry filter state into the target page even though the target supports it: 'Unassigned loads' and 'Late' both link to bare /dispatch instead of /dispatch?view=unassigned / a late-filtered view; 'Unbilled'/'Overdue' link to bare /billing. The user re-derives the filter the card already computed.
  - *Benchmark:* In Datadog and Stripe, clicking a metric/aging bucket lands on the list pre-filtered to exactly that cohort (the URL encodes it); Linear's dashboard counts open pre-filtered issue views.
  - Evidence: `src/app/page.tsx:424-427 (href="/dispatch", href="/billing" with no params) vs dispatch-board.tsx:116-121 (?view= exists)`
- **[MEDIUM]** No recents, favorites/pins, or frecency anywhere: the palette opens to a static Pages list plus arbitrary first-8 slices of each entity table, the sidebar has no pinned/saved views section, and nothing tracks recently viewed loads/brokers.
  - *Benchmark:* Linear's Cmd+K leads with recent items and learns frecency; Stripe search surfaces recently viewed objects; Datadog has starred dashboards and saved views pinned in nav.
  - Evidence: `src/components/command-palette.tsx:78-84 (plain .slice(0,8), no recency source), src/components/app-shell.tsx:31-39 (static NAV, no pin section)`
- **[LOW]** No sidebar badges/counts despite the product being exception-driven: the shell computes nothing per nav item (e.g., unassigned count on Dispatch, overdue count on Billing), so the 'needs attention' signal exists only if you're already on the dashboard. The OpsStatusChip is deliberately non-interactive (a status light you cannot click through to the failing jobs), which is an anti-pattern for an error surface.
  - *Benchmark:* Linear badges inbox/triage counts on nav items; Datadog badges monitor states and every status indicator links to the drill-down; Stripe surfaces actionable counts (disputes, unverified) in nav.
  - Evidence: `src/components/app-shell.tsx:31-39, 76-93 (NavItem has no badge slot), 172-218 (chip: 'Deliberately non-interactive')`
- **[LOW]** Filter state uses history.replaceState exclusively, so Back never steps between meaningfully different views the user created on one page (e.g., all → unassigned tab, table → board) — Back always exits the page entirely; combined with drawers not being in history, back-button behavior is 'never wrong but never helpful'. Also ?f= is raw JSON in the querystring, which is ugly and fragile for hand-editing/sharing compared to flat params.
  - *Benchmark:* Stripe and Datadog push distinct filtered views into history where the view change is a navigation-scale action, and use flat human-readable params (status=open&created[gte]=...).
  - Evidence: `src/lib/hooks/use-url-state.ts:76-80 (replaceState only), src/components/dispatch-board.tsx:123-126 (JSON.stringify into ?f=)`
- **[LOW]** Minor code smells in the nav layer: the palette trigger opens the palette by dispatching a synthetic KeyboardEvent instead of shared state, and the PAGES list is a hand-maintained duplicate of AppShell's NAV (acknowledged in a comment) — both are drift risks as routes grow.
  - *Benchmark:* Linear/Stripe-grade codebases derive palette destinations and nav from one route manifest; triggers share a store (e.g., zustand/context) rather than synthesizing keyboard events.
  - Evidence: `src/components/command-palette.tsx:230-236 (dispatchEvent synthetic ⌘K), 34-46 ('kept separate rather than imported' comment)`

<details><summary>Files examined (18)</summary>

- `/Users/usaidkhujaev/BillingClerk/src/components/app-shell.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/command-palette.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/lib/hooks/use-url-state.ts`
- `/Users/usaidkhujaev/BillingClerk/src/components/dispatch-board.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/billing-view.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/load-drawer.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/drivers-section.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/settlements-section.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/section-header.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/drill-down-drawer.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/overdue-call-list.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/dashboard-analysis.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/dispatch/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/billing/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/settings/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/reports/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/accept-invite/page.tsx`

</details>


## Data tables & list views — Grade: C+

**Summary:** The shared DataTable primitive has genuinely good fundamentals — raw-value sorting for money/dates, column visibility, localStorage persistence, filtered+sorted CSV export with a cents-to-dollars hook, deterministic skeletons — which puts it above a bare internal tool. But the entire interaction tier that defines Linear/Retool/Stripe tables is absent: no row selection or bulk actions, no per-column filtering UI, no column resize/reorder, no keyboard navigation, no virtualization (the "All" page size renders the full dataset into the DOM), no density toggle, no saved views. The flagship dispatch table bypasses the primitive entirely with a duplicated bespoke implementation, and the advertised sticky header is structurally unable to engage because the table wrapper is an overflow-x-auto scroll container.

### Strengths

- One documented, generic TanStack-backed DataTable primitive reused across billing, drivers, settlements, customers, reports, and drill-down drawer — with sort-on-raw-cents/timestamps discipline enforced in every consumer (never sorting formatted strings)
  - Evidence: `src/components/ui/data-table.tsx:3-18; billing-view.tsx:120,150; settlements-section.tsx:222; customers-section.tsx:194`
- Column visibility toggle via a checkbox popover, with per-column opt-out (enableHiding:false on action columns) and label fallback through meta.label
  - Evidence: `src/components/ui/data-table.tsx:357-386; customers-section.tsx:334; drivers-section.tsx:184`
- Sort + column-visibility persistence to localStorage under bc.table.<key>, with SSR guard, corrupt-JSON fallback, quota-safe writes, and deliberate exclusion of stale pageIndex
  - Evidence: `src/components/ui/data-table.tsx:44-77, 153-176`
- CSV export operates on the filtered+sorted pre-pagination row model, visible columns only, RFC-4180 escaping, and a meta.export hook so money columns export dollars instead of raw integer cents
  - Evidence: `src/components/ui/data-table.tsx:79-86, 207-239; billing-view.tsx:124,141; customers-section.tsx:199`
- Consistent loading/error/empty triad: deterministic non-jittering table skeleton, in-region QueryError with Retry that preserves surrounding chrome, and view-aware empty states on dispatch ('Everything's assigned' vs 'No loads yet')
  - Evidence: `src/components/ui/query-state.tsx:27-64, 75-94; dispatch-board.tsx:424-440`
- renderSubRow receives the live visible-leaf-column count so expanded edit/drill-down rows keep correct colSpan when columns are hidden
  - Evidence: `src/components/ui/data-table.tsx:117-120, 328; customers-section.tsx:415-466`
- Dispatch list state is deep-linkable: search, triage tab, table/board mode, and field filters mirror into the URL, giving shareable refresh-proof filtered views (a real Linear/Stripe trait)
  - Evidence: `src/components/dispatch-board.tsx:110-126`
- Inline editing exists on billing rows (tinted status select, due-date input with overdue highlight, blur-committed notes) and per-row edit mode on drivers
  - Evidence: `src/components/billing-view.tsx:153-281; drivers-section.tsx:103-201`
- Multi-column initial sort used where it matters (oldest-past-due then owed on the AR table) and page-size selector with range indicator (X–Y of N)
  - Evidence: `src/components/customers-section.tsx:412; data-table.tsx:338-356`

### Gaps

- **[HIGH]** No row selection or bulk actions anywhere — no checkbox column, no 'N selected' action bar, no bulk status change / bulk invoice / bulk export of selected rows. grep for rowSelection/enableRowSelection returns zero hits in src/.
  - *Benchmark:* Linear and Stripe treat multi-select + floating bulk-action bar as table baseline (bulk status change, bulk archive, export selected); Retool tables ship selection out of the box
  - Evidence: `src/components/ui/data-table.tsx:178-198 (no rowSelection in table state); repo-wide grep negative`
- **[HIGH]** No virtualization and no server-side pagination: every table fetches the full dataset client-side (useLoads), and the 'All' page-size sentinel (100000) mounts every row into the DOM. At 5k loads the dispatch table renders 5k complex <tr>s with popovers each — guaranteed jank — and the billing page mounts one DataTable per week group at pageSize=100.
  - *Benchmark:* Datadog/Linear virtualize long lists (tanstack-virtual/react-window); Stripe paginates server-side with cursor APIs so the client never holds 5k rows
  - Evidence: `src/components/ui/data-table.tsx:88-91; dispatch-board.tsx:130,472; billing-view.tsx:319,477-488`
- **[HIGH]** No keyboard navigation or table a11y semantics: rows aren't focusable (onRowClick is click-only on <tr> with no tabIndex/role/onKeyDown), sortable headers are raw <th onClick> with no button semantics and no aria-sort, and there are no j/k or arrow-key row bindings.
  - *Benchmark:* Linear is fully keyboard-driven (arrow/j-k navigation, enter to open, x to select); Stripe tables expose aria-sort and focusable rows
  - Evidence: `src/components/ui/data-table.tsx:253-281, 305-310; grep for onKeyDown/tabIndex/aria-sort in data-table.tsx and dispatch-load-row.tsx returns nothing`
- **[HIGH]** The sticky header cannot actually engage: TableHead sets 'sticky top-0' but the shadcn Table wraps <table> in a div with overflow-x-auto (which computes overflow-y:auto), making that height-unconstrained div the sticky containing block — it never scrolls vertically, so headers scroll away with the page on every consumer. Even if it escaped, top-0 z-10 would pin underneath the page's sticky nav (z-40 at top-0).
  - *Benchmark:* Stripe/Datadog headers remain pinned while scrolling long lists, offset below the app chrome
  - Evidence: `src/components/ui/data-table.tsx:262-267; src/components/ui/table.tsx:8-19; billing-view.tsx:430 (sticky nav z-[40] top-0)`
- **[HIGH]** The flagship dispatch table bypasses the DataTable primitive: hand-rolled headers with duplicated sortCaret and a duplicated pagination bar, only 5 of 12 columns sortable (Origin, Destination, Vehicle, Driver, Delivery, Miles, RPM are dead headers), and none of the primitive's column-visibility, CSV export, or state persistence on the product's highest-traffic list.
  - *Benchmark:* In Linear/Attio every list surface shares one table system, so capabilities (hide columns, export, sort anything) are uniform across the app
  - Evidence: `src/components/dispatch-board.tsx:83-84, 240-248, 394-494 vs data-table.tsx:95-99, 459-494`
- **[HIGH]** No per-column filtering UI anywhere in the primitive: dispatch declares columnFilters state that no UI ever sets (dead code), and the drivers roster, settlements history, and the entire Customers/AR table have NO search or filter at all — DataTable's globalFilter prop is only wired on billing/reports surfaces.
  - *Benchmark:* Stripe's list filtering lets you stack typed filters per field (status is, amount >, date between); Airtable/Retool give every column a filter affordance
  - Evidence: `src/components/dispatch-board.tsx:254 (columnFilters never written); drivers-section.tsx:245-252, settlements-section.tsx:400-407, customers-section.tsx:408-467 (no globalFilter prop)`
- **[MEDIUM]** No saved views or named filter presets. Dispatch's URL-state is good plumbing, but there is no way to save 'My overdue Midwest loads' as a named, recallable view; table persistence covers only sort + hidden columns.
  - *Benchmark:* Linear's saved views and Stripe's saved filter sets are core workflow primitives buyers explicitly look for
  - Evidence: `src/components/ui/data-table.tsx:48-51 (persisted shape is sorting+visibility only); dispatch-board.tsx:115-126`
- **[MEDIUM]** No column resize, no column reorder, no row-density toggle — column layout is fixed by ColumnDef order and meta.className widths.
  - *Benchmark:* Retool/Airtable ship drag-to-resize and drag-to-reorder columns; Linear and Datadog offer compact/comfortable density
  - Evidence: `src/components/ui/data-table.tsx (no columnSizing/columnOrder state; repo grep for ColumnResiz/columnOrder negative)`
- **[MEDIUM]** Multi-column sort exists only via TanStack's undiscoverable default shift-click, with no sort-priority indicator (the caret shows direction only, never 1/2 ordering), so users cannot see or manage a two-key sort like the AR table's default.
  - *Benchmark:* Airtable/Retool show numbered sort badges and a sort-manager panel for multi-key sorts
  - Evidence: `src/components/ui/data-table.tsx:95-99, 279; customers-section.tsx:412 (two-column initialSort renders as two identical carets)`
- **[MEDIUM]** Inline editing gives no save feedback or optimistic state: billing notes commit silently on blur (defaultValue + onBlur, no pending/saved indicator, no undo), and the due-date input PATCHes on every change event with no debounce or confirmation.
  - *Benchmark:* Airtable/Attio show cell-level saving/saved affordances and support Escape-to-revert; Linear applies optimistic updates with undo toasts
  - Evidence: `src/components/billing-view.tsx:163-169, 271-277, 394-401`
- **[MEDIUM]** persistKey="billing-week" is shared by every simultaneously-mounted WeeklyBillingGroup DataTable — N instances write the same localStorage key on each state change (last writer wins), and hiding a column in one week's table doesn't reflect in its siblings until remount, despite the prop docs saying each call site needs a distinct key.
  - *Benchmark:* Stripe/Linear persist view state per-view with a single authoritative store, never racing writers
  - Evidence: `src/components/billing-view.tsx:317 vs data-table.tsx:128-132, 167-176`
- **[LOW]** Export is CSV-only with no Excel option, no toast/feedback after download, a dateless generic filename ('table-export.csv' on tables without persistKey, e.g. drivers and reports), and no row-count confirmation; exporting 'page 1 visible' vs 'all' is not communicated in the UI.
  - *Benchmark:* Stripe's export dialog lets you pick columns/date range/format and emails large exports; Datadog names exports with context and timestamps
  - Evidence: `src/components/ui/data-table.tsx:232-238; drivers-section.tsx:245-252 and reports/page.tsx:470-475 (no persistKey → generic filename)`
- **[LOW]** Sort indicators are raw text glyphs (▲ ▼ ⇅) rather than designed icons, and the default in-table empty state is a bare 'No records.' string with no action — visual polish below the component library's own standard (Phosphor icons everywhere else).
  - *Benchmark:* Linear/Stripe use crafted chevron icons with animated transitions and actionable empty states (CTA to create/clear filters)
  - Evidence: `src/components/ui/data-table.tsx:95-99, 290-294; dispatch-board.tsx:83-84`

<details><summary>Files examined (9)</summary>

- `/Users/usaidkhujaev/BillingClerk/src/components/ui/data-table.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/table.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/query-state.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/dispatch-board.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/billing-view.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/drivers-section.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/settlements-section.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/customers-section.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/reports/page.tsx`

</details>


## Forms, validation & input UX — Grade: C+

**Summary:** Every form in the product is hand-rolled useState/FormData with toast-only error surfacing — zod exists but only at the API boundary, and react-hook-form is absent entirely. There are pockets of genuine Linear-class craft (optimistic undoable load updates, a keyboard-navigable broker combobox, live settlement-split preview, pre-validated invite states), but the fundamentals a Stripe-literate buyer checks first — inline field-level errors, visible labels and required indicators, money/phone input formatting, unsaved-changes protection, and submit pending states on the flagship form — are missing or inconsistent. It reads as a capable internal tool with flashes of polish, not a top-tier SaaS form system.

### Strengths

- Optimistic, undoable saves on load updates rival Linear: cache written immediately in onMutate, rolled back on error, and success shows a 'Saved — Undo' toast whose action replays the inverse patch — shared by every call site (billing, dispatch inline, drawer) with no per-form wiring.
  - Evidence: `src/lib/hooks/use-loads.ts:437-467`
- BrokerCombobox is a real designed input: filter-as-you-type capped at 8 results, full ArrowUp/Down/Enter/Escape keyboard nav, Enter-guarding so picking a row never accidentally submits the form, and a discrete onSelect (once per pick, incl. exact-match blur confirm) that drives terms autofill and blocked-broker checks.
  - Evidence: `src/components/ui/broker-combobox.tsx:87-98,114-123`
- Contextual business-rule validation inline in the form: picking a blocked broker renders an in-form danger banner with the block reason before submit, and the rate/driver-pay pair shows a live computed settlement split ('Company keeps $X / Driver gets $Y') using the canonical money.ts settle().
  - Evidence: `src/components/ingestion/load-review-form.tsx:126-136,247-261`
- accept-invite validates the token BEFORE offering OAuth and renders distinct copy per failure state (missing/invalid/used/expired) instead of letting the user round-trip through Google to an opaque error — Stripe-grade error recovery on that one flow.
  - Evidence: `src/app/accept-invite/page.tsx:25-68`
- AI-tier selection uses optimistic select-to-save with rollback on failure, and API-key saves have proper per-key pending state (spinner in button, disabled while saving, disabled when empty).
  - Evidence: `src/app/settings/page.tsx:77-92,213-220`
- The ingestion sidebar routes capture by gesture (drop file / paste image / paste text / manual) with a single parse path and deliberate state reset on close so a stale contentHash can never poison the next load.
  - Evidence: `src/components/ingestion-sidebar.tsx:94-98,155-174,280-310`
- The shared Input/Button primitives already ship aria-invalid styling (destructive border + ring), so the design system is ready for field-level errors — the forms just never set aria-invalid.
  - Evidence: `src/components/ui/input.tsx:13`

### Gaps

- **[HIGH]** No schema-driven client validation anywhere: zod schemas exist (loadCreateSchema, validation.ts) but are used only in API routes; every client form is hand-rolled useState or raw FormData harvest (Object.fromEntries), and react-hook-form is not in the dependency tree at all.
  - *Benchmark:* Stripe Dashboard and Linear validate against the same schema client- and server-side; typed field registration (react-hook-form/zod resolvers or equivalent) yields per-field error state for free.
  - Evidence: `src/components/ingestion/load-review-form.tsx:72-75; src/lib/validation.ts:185; package.json (zod present, react-hook-form absent)`
- **[HIGH]** Zero inline field-level errors in the entire app: every server 4xx (400 MoneyError, 409 duplicate load, invite failures, customer PATCH failures) is surfaced as a toast or silently dropped — never mapped back to the offending input with aria-invalid + message under the field.
  - *Benchmark:* Stripe maps API error codes to the exact field, focuses it, and shows red inline copy; toast-only errors force the user to hunt for the bad input.
  - Evidence: `src/components/ingestion-sidebar.tsx:55 (onError toast), src/app/api/loads/route.ts:30,191; src/components/customers-section.tsx:121`
- **[HIGH]** The flagship 'Verify & Commit Asset' submit button has no pending/disabled state: createLoad.isPending is never passed into LoadReviewForm, so a slow POST allows double-submit (the 409 dedupe on contentHash is the only backstop, and manual-entry loads have no hash) and gives zero feedback that a save is in flight.
  - *Benchmark:* Linear/Stripe disable the submit and show an inline spinner or optimistically close instantly; a dead-feeling button on the core money-entry form is disqualifying.
  - Evidence: `src/components/ingestion/load-review-form.tsx:277-279; src/components/ingestion-sidebar.tsx:50-56,399`
- **[HIGH]** No unsaved-changes guard: clicking the backdrop (or the X) of the ingestion sidebar closes it and an effect deliberately wipes every field — a dispatcher mid-way through a 15-field manual load entry loses all of it with no confirm; no beforeunload handler exists anywhere in src/.
  - *Benchmark:* Linear and Stripe intercept dismissal of dirty panels ('Discard changes?') or auto-persist drafts; destroying 2 minutes of data entry on a stray click is a trust-breaking failure.
  - Evidence: `src/components/ingestion-sidebar.tsx:326-331 (overlay onClick=onClose), 155-174 (reset-on-close effect); grep for beforeunload returns nothing`
- **[MEDIUM]** Placeholder-as-label antipattern with no required-field indication: core inputs (customer, load #, origin, destination, gross rate, driver pay) have placeholders but no visible labels and no asterisk/required marker; once filled, the user can't tell what a field is, and the only validation feedback is the browser-native bubble from the bare `required` attribute.
  - *Benchmark:* Stripe forms always have persistent labels above inputs, explicit optional/required marking, and styled inline validation — never naked browser tooltips.
  - Evidence: `src/components/ingestion/load-review-form.tsx:137,160-161,222-245`
- **[MEDIUM]** No input masking or format-as-you-type: money fields are bare type="number" step=0.01 with a $ span overlay (no thousands separators, no cents normalization on blur, spinner arrows active, scroll-wheel can silently change a rate), phone fields are plain text with no mask, and the VIN field claims '17-digit' but allows maxLength 20 with no pattern.
  - *Benchmark:* Stripe formats currency as you type (1234.5 → $1,234.50 on blur) and masks phone/ID inputs; Datadog/Retool at minimum normalize on blur.
  - Evidence: `src/components/ingestion/load-review-form.tsx:220-245,150; src/components/drivers-section.tsx:222-228`
- **[MEDIUM]** APIKeyInput is defined inside APIVaultSection's render body, so its type identity changes every parent render — any parent state change (configs arriving after the mount fetch, savingKey flipping) remounts the input and silently wipes whatever key the user had typed plus the show/hide toggle.
  - *Benchmark:* Component-in-render is a lint-blocked antipattern at any of the benchmark shops; typed-but-lost input is a direct data-entry defect.
  - Evidence: `src/app/settings/page.tsx:175-224 (nested component with its own useState val/show inside line 130's component)`
- **[MEDIUM]** Most forms aren't <form> elements, so Enter-to-submit and native validation don't work: the invite row, add-driver row, and customer edit panel are div+onClick buttons; invite ('if (!email) return') and add-driver ('if (!newDriver.name) return') fail silently on empty/invalid input with no feedback, and the invite email gets no format validation despite type="email" (which is inert outside a form).
  - *Benchmark:* Linear submits every inline composer on Enter/Cmd+Enter; Stripe never no-ops a click — the button is disabled with a reason or the field errors.
  - Evidence: `src/app/settings/page.tsx:410-411,507-522; src/components/drivers-section.tsx:73-76,219-235; src/components/customers-section.tsx:427-453`
- **[MEDIUM]** No autofocus on any form open: the ingestion sidebar, add-driver row, invite input, and customer edit panel all open without focusing the first field (autoFocus exists only in command-palette, settlements, and dispatch filter/inline), and the customer edit Save button has no pending/disabled state so double-click double-PATCHes.
  - *Benchmark:* Linear focuses the first input of every dialog/panel instantly; Retool/Stripe disable Save while the mutation is in flight.
  - Evidence: `src/components/ingestion-sidebar.tsx:366-403; src/components/customers-section.tsx:110-123,451; src/components/drivers-section.tsx:219-235`
- **[LOW]** Inconsistent confirmation primitives: the blocked-broker submit gate uses native window.confirm() — an unstyled browser dialog that visually breaks the product — while every other destructive action uses the styled useConfirm dialog.
  - *Benchmark:* No benchmark product ever shows a native confirm(); Linear/Stripe use one consistent, branded confirmation surface.
  - Evidence: `src/components/ingestion/load-review-form.tsx:71 vs src/components/drivers-section.tsx:89-93`
- **[LOW]** Driver phone is declared in the form model but has no input anywhere — the add row renders Name/Type/Truck/Margin/Cars-wk and the inline edit columns cover name/type/truck/margin/capacity, so the roster forever shows 'No phone' with no way to set it from the UI.
  - *Benchmark:* Retool/Attio-class CRUD exposes every displayed field for editing; a displayed-but-uneditable field is a dead end.
  - Evidence: `src/components/drivers-section.tsx:31-38 (phone in NewDriverForm), 115 (renders d.phone || 'No phone'), 219-235 (no phone input)`
- **[LOW]** Numeric coercion swallows input errors: margin % uses parseFloat(value) || 0 so a typo silently becomes 0% (which changes real settlement money), with no min/max clamp against the 0-100 domain and no error shown.
  - *Benchmark:* Stripe rejects/flags unparseable numeric input inline rather than coercing money-affecting values to a silent default.
  - Evidence: `src/components/drivers-section.tsx:157,227`

<details><summary>Files examined (13)</summary>

- `/Users/usaidkhujaev/BillingClerk/src/app/settings/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/login/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/accept-invite/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ingestion/load-review-form.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ingestion-sidebar.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/customers-section.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/drivers-section.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/broker-combobox.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/input.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/lib/hooks/use-loads.ts`
- `/Users/usaidkhujaev/BillingClerk/src/lib/validation.ts`
- `/Users/usaidkhujaev/BillingClerk/src/app/api/loads/route.ts`
- `/Users/usaidkhujaev/BillingClerk/package.json`

</details>


## Loading / empty / error / success feedback states — Grade: B

**Summary:** Well above internal-tool level: there is a centralized loading/error/empty triad (TableSkeleton/QueryError/EmptyState) applied to every table surface, Linear-style optimistic updates with rollback and "Saved — Undo" toasts baked into the shared load mutation, a promise-based branded confirm dialog, and Sentry-wired error boundaries at both route and root level. What keeps it out of A territory: the dashboard (the landing page) renders $0.00 KPIs and "No outstanding AR"-style empty states during the initial fetch instead of skeletons, three surfaces still use native window.confirm, empty states mostly lack Stripe-style CTAs, and the root loading.tsx is a generic centered spinner rather than route-shaped skeletons.

### Strengths

- Optimistic updates with rollback plus a 'Saved — Undo' action toast on every load edit (status, notes, driver, invoice status, due date), with money fields deliberately excluded from optimism and an inverse-patch guard so no partial/corrupting undo is ever offered — this is the Linear signature pattern, implemented once in the hook so all call sites (billing rows, dispatch inline edits, load drawer) inherit it
  - Evidence: `src/lib/hooks/use-loads.ts:437-467 (onMutate snapshot/merge, onError rollback at 450-452, undo toast at 461-463), inversePatch at 365-388`
- Centralized state triad — TableSkeleton (deterministic-width shimmer, no jitter, role=status), QueryError (in-place data-region error card with Retry that keeps nav/filters usable), EmptyState — used consistently across billing, dispatch, drivers, customers, settlements tables
  - Evidence: `src/components/ui/query-state.tsx:27,75,103; consumers at src/components/billing-view.tsx:472-474, src/components/dispatch-board.tsx:415-421, src/components/drivers-section.tsx:239-242, src/components/customers-section.tsx:402-405, src/components/settlements-section.tsx:394-397`
- View- and search-aware empty-state copy on dispatch ('No loads match your search' vs 'Everything's assigned' vs 'No loads yet') so a filtered-to-nothing view is never mislabeled as an empty account — mirrored in both table and kanban
  - Evidence: `src/components/dispatch-board.tsx:425-439; src/components/dispatch-board-kanban.tsx:241-259`
- Full error-boundary ladder: route error.tsx reports to Sentry with a digest ref shown to the user (Stripe-style 'Ref: xxx'), and global-error.tsx uses inline styles because the CSS pipeline may be unmounted — a detail most teams miss
  - Evidence: `src/app/error.tsx:19-29; src/app/global-error.tsx:12-47`
- Promise-based branded confirm dialog (accessible shadcn AlertDialog, destructive variant default, double-trigger-safe resolver) used for delete load, delete driver, settlement finalize, and settings revoke/remove
  - Evidence: `src/components/ui/confirm.tsx:47-107; call sites src/components/load-drawer.tsx:84, src/components/drivers-section.tsx:89, src/components/settlements-section.tsx:177, src/app/settings/page.tsx:446,483`
- Silent-failure class systematically eliminated: requestJson turns HTTP 4xx/5xx into thrown Errors so onError always fires, driver mutations default to toast.error(e.message), and the driver-delete 409 (has history) surfaces its server message
  - Evidence: `src/lib/hooks/use-loads.ts:10-15 (rationale), src/lib/hooks/use-drivers.ts:65,97-99`
- Pending states on mutating buttons throughout: invoice generation per-row generatingId, reports 'Running…' disabled button, settings key-save spinner, login disabled submit, add-driver isPending guard
  - Evidence: `src/components/billing-view.tsx:382-386; src/app/reports/page.tsx:440-441; src/app/settings/page.tsx:218; src/app/login/page.tsx:84-87; src/components/drivers-section.tsx:74,230`
- AI parse (long op) has a dedicated in-context loading treatment — the drop zone flips to a spinner with 'Reading your rate con…', all inputs disable, and failure falls back to a toast with an actionable escape hatch ('Try entering it manually')
  - Evidence: `src/components/ingestion/capture-panel.tsx:55-58,90-114; src/components/ingestion-sidebar.tsx:243-256`
- Stale-data indicator on the revenue chart ('Refreshing…' on isFetching) plus a four-state chart (loading shimmer / error with retry / purposeful empty / data)
  - Evidence: `src/components/RevenueTrendChart.tsx:161-213`
- Accept-invite page has distinct designed copy per token state (loading/valid/used/expired/invalid/missing) — no 'You've been invited' on a dead link
  - Evidence: `src/app/accept-invite/page.tsx:14-74`
- Documented state-correctness reasoning: initialData deliberately omitted so isLoading is real and tables never flash 'Empty' during first fetch; customers section keeps a first-load flag for the same reason
  - Evidence: `src/lib/hooks/use-loads.ts:221-231,236-244; src/components/customers-section.tsx:71-73`

### Gaps

- **[HIGH]** Dashboard (the app's landing page) has NO loading state for its own data: it destructures `const { data: loads = [] } = useLoads()` without isLoading, so on every cold load the exec KPIs render $0.00 and the zone cards render their EMPTY states ('No outstanding AR', 'No revenue in pipeline') until the fetch resolves — the exact loading/empty conflation the use-loads.ts comment says was fixed for tables. A buyer's first screen shows fake zeros.
  - *Benchmark:* Linear and Stripe Dashboard skeleton every metric tile until data resolves; Stripe never renders a $0 that means 'loading'. The fix pattern already exists in this repo (TableSkeleton / isLoading gating) but was not applied to the dashboard zones.
  - Evidence: `src/app/page.tsx:147-148 (no isLoading destructure); src/components/ar-aging-bar.tsx:118-123 and src/components/billing-pipeline.tsx:103-107 (total<=0 → EmptyState, true during fetch); contrast src/lib/hooks/use-loads.ts:221-225 which documents this exact bug class`
- **[MEDIUM]** Native window.confirm still used on three surfaces — contact-book discard-unsaved-changes, blocked-broker override in the load review form, and report-template overwrite — inconsistent with the branded useConfirm dialog used everywhere else (unstyled, non-brand, blocks the main thread, no keyboard/focus styling parity)
  - *Benchmark:* Linear/Stripe never surface browser-native dialogs; every confirmation is an in-product modal with consistent typography and destructive-action styling
  - Evidence: `src/components/contact-book.tsx:105,109; src/components/ingestion/load-review-form.tsx:71; src/app/reports/page.tsx:149`
- **[MEDIUM]** Empty states are copy-only — none carry a CTA button. Dispatch's empty says 'Add a load or scan a rate con to get started' but gives no button to do it; billing's 'No Billing Records Found', drivers' plain 'No drivers yet.' span, customers' 'No customers yet.', and data-table's default bare 'No records.' all dead-end. The shared EmptyState in query-state.tsx doesn't even accept an action prop (the dashboard variant in empty-state.tsx does, but table surfaces use the CTA-less one).
  - *Benchmark:* Stripe's empty states are onboarding surfaces: illustration + one-line value prop + primary CTA ('Create your first invoice') + docs link. Linear's empty views offer the creation action inline.
  - Evidence: `src/components/dispatch-board.tsx:431-437 (copy, no button); src/components/billing-view.tsx:490-494; src/components/drivers-section.tsx:251; src/components/customers-section.tsx:414; src/components/ui/data-table.tsx:292; src/components/ui/query-state.tsx:103-121 (no action prop)`
- **[MEDIUM]** Route-level loading is a single generic centered spinner for every route — no per-route loading.tsx, no page-shaped skeleton (nav/tabs/table silhouette). First paint of dispatch, billing, reports etc. is a blank region with a spinner.
  - *Benchmark:* Linear streams an app-shell skeleton that mirrors the destination layout (sidebar rows, list rows); Stripe renders per-page skeletons matching the table/chart geometry so the transition doesn't flash-relayout
  - Evidence: `src/app/loading.tsx:6-13 (only loading boundary in the tree; find returned no per-route loading.tsx)`
- **[MEDIUM]** No offline or failed-background-refetch handling: retry is 1 and refetchOnWindowFocus is on, but there is no offline banner, no onlineManager wiring, and no indicator when a background refetch fails after initial success — TanStack silently keeps stale data with no 'data may be out of date' signal. The 'Refreshing…' isFetching indicator exists on exactly one chart; every table lacks it.
  - *Benchmark:* Linear shows a persistent offline/reconnecting pill and queues mutations; Datadog banners stale panels with last-updated timestamps and a degraded-data indicator per widget
  - Evidence: `src/app/providers.tsx:12-23 (whole client config — no onError/offline handling); src/components/RevenueTrendChart.tsx:213 (the only isFetching indicator found)`
- **[MEDIUM]** Long-running AI document parse is an indeterminate spinner only ('Reading your rate con…') — no staged progress (uploading → extracting → done), no file-size/upload progress, no cancel; a failure discards the toast context and the user's file entirely (catch swallows the server error message and shows a generic failMsg)
  - *Benchmark:* Stripe/Retool-class products show staged progress with per-step status for multi-second server ops, keep the failed artifact for retry, and surface the actual error reason; a toast.promise loading→success/error chain is the floor
  - Evidence: `src/components/ingestion-sidebar.tsx:243-256 (catch { toast.error(failMsg) } — server `error` string thrown then discarded); src/components/ingestion/capture-panel.tsx:55-58 (indeterminate spinner)`
- **[LOW]** Destructive deletes are confirm-only with no undo: load delete is 'permanently removes… cannot be undone' while non-destructive edits DO get undo toasts — inverted from the benchmark, where the most dangerous action has the best recovery. No soft-delete/trash affordance.
  - *Benchmark:* Linear deletes optimistically with an Undo toast (soft-delete window); Stripe archives rather than hard-deletes and confirms only truly irreversible actions
  - Evidence: `src/components/load-drawer.tsx:84-85; src/lib/hooks/use-loads.ts:513-530 (useDeleteLoad — no optimistic/undo path, unlike useUpdateLoad)`
- **[LOW]** Success feedback is inconsistent across mutations: driver create/update and dispatch driver-assign show no success confirmation at all (only the shared undo toast covers load edits; useDriverMutation wires onError toast but no onSuccess), while other flows toast 'Saved.' — some writes feel acknowledged, others silent
  - *Benchmark:* Linear/Stripe give uniform low-key confirmation (optimistic UI + toast or subtle inline check) for every write, per a single feedback policy
  - Evidence: `src/lib/hooks/use-drivers.ts:59-67 (onError toast only, no success feedback); contrast src/components/contact-book.tsx:132 and src/components/customers-section.tsx:117`
- **[LOW]** No not-found.tsx anywhere — an unknown URL falls through to Next's default unstyled 404, off-brand next to the carefully styled error boundaries
  - *Benchmark:* Linear/Stripe ship designed 404 pages with navigation back to safety
  - Evidence: `find over src/app returned only loading.tsx/error.tsx/global-error.tsx — no not-found.tsx`

<details><summary>Files examined (33)</summary>

- `/Users/usaidkhujaev/BillingClerk/src/app/loading.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/error.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/global-error.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/providers.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/settings/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/reports/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/login/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/accept-invite/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/query-state.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/confirm.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/sonner.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/data-table.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/empty-state.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/lib/hooks/use-loads.ts`
- `/Users/usaidkhujaev/BillingClerk/src/lib/hooks/use-drivers.ts`
- `/Users/usaidkhujaev/BillingClerk/src/components/dispatch-board.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/dispatch-board-kanban.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/billing-view.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/drivers-section.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/customers-section.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/settlements-section.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/contact-book.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/load-drawer.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ingestion-sidebar.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ingestion/capture-panel.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ingestion/load-review-form.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/RevenueTrendChart.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ar-aging-bar.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/billing-pipeline.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/pay-velocity.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/overdue-call-list.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/stat-card.tsx`

</details>


## Accessibility & keyboard support — Grade: B-

**Summary:** The recent a11y pass is real and unusually rigorous for a product this young — hand-rolled drawers have full dialog semantics with focus trap + focus restore, the kanban has dnd-kit KeyboardSensor with custom screen-reader announcements, and globals.css documents measured WCAG contrast ratios per token. But residual distance to Linear/Stripe is substantial: no reduced-motion support at all despite framer-motion springs everywhere, a keyboard model of exactly two chords (⌘K/⌘B) with no shortcut cheatsheet or list navigation, mouse-only table rows and sort headers, placeholder-only labels in the core load-ingestion form, and no skip link plus nested <main> landmarks. A design-literate buyer running axe + a keyboard-only walkthrough would find the foundations credible but the coverage clearly below Stripe's AA discipline and far below Linear's keyboard model.

### Strengths

- Hand-rolled slide-over drawers implement the full dialog contract: role=dialog/aria-modal/aria-labelledby, Escape-to-close, focus moved to close button on open, and focus RESTORED to the previously focused element on close — the detail most internal tools skip.
  - Evidence: `src/components/load-drawer.tsx:100-137 and src/components/drill-down-drawer.tsx:168-210`
- Custom focus trap re-queries the focusable set on every keydown (not a stale mount-time snapshot), correctly handling the drawers' dynamic/collapsible content, and handles the zero-focusables edge case.
  - Evidence: `src/lib/hooks/use-focus-trap.ts:22-53`
- Dispatch kanban is keyboard-operable and screen-reader-narrated: dnd-kit KeyboardSensor plus DOMAIN-SPECIFIC custom Announcements/ScreenReaderInstructions (lane names spoken on pickup/move/drop), role=region per column with load counts, role=group lanes, per-card aria-labels, and an sr-only text equivalent for the color-only urgency strip.
  - Evidence: `src/components/dispatch-board-kanban.tsx:176-270, 280-281, 352-353, 393, 421`
- globals.css is a genuinely Stripe-grade contrast artifact: tokens carry MEASURED ratios in comments — muted-foreground raised 4.73:1→6.8:1 so /70-/50 opacity call sites still clear AA, destructive re-tuned to 5.08:1 with an explicit forbidden-pairing note, focus ring alpha raised 1.81:1→3.62:1 with a 'use ring-ring UNMODIFIED' rule, a documented hairline-border contrast exception with compensating controls, and a global `outline-ring` base rule so unstyled elements still get a passing default focus outline.
  - Evidence: `src/app/globals.css:22-27, 30-46, 52-66, 234-239`
- Global cmdk ⌘K/Ctrl+K command palette (pages + loads + brokers + drivers) with a kbd-hint footer (↑↓/↵/esc), lazy data fetching, and a header trigger that reuses the exact keydown code path; ⌘B toggles the sidebar.
  - Evidence: `src/components/command-palette.tsx:58-67, 211-215, 227-243; src/components/app-shell.tsx:64`
- Consistent focus-visible ring language (focus-visible:ring-ring ring-[3px]) applied across ~25 input/select call sites plus the shared Input primitive; aria-pressed on column-visibility and view toggles; aria-labels on icon-only buttons and per-row controls (e.g. 'Due date for load X'); role=status on loading and query states.
  - Evidence: `src/components/ui/input.tsx:12; src/components/ui/data-table.tsx:373; src/components/billing-view.tsx:167,185,440; src/components/app-shell.tsx:110,123; src/app/loading.tsx:8-10; src/components/ui/query-state.tsx:41`

### Gaps

- **[HIGH]** Zero reduced-motion support: no prefers-reduced-motion media query, no useReducedMotion, no MotionConfig anywhere in src — while framer-motion spring-animates drawers (x:'100%' slide + backdrop fade), login, settings, and the ingestion sidebar, and tw-animate-css animates dialogs. Fails WCAG 2.3.3 for vestibular-disorder users.
  - *Benchmark:* Linear and Stripe honor OS-level prefers-reduced-motion globally; with framer-motion this is a one-line <MotionConfig reducedMotion='user'> at the provider root.
  - Evidence: `grep for prefers-reduced-motion/useReducedMotion/MotionConfig across src returns nothing; framer-motion used in src/components/load-drawer.tsx, drill-down-drawer.tsx, ingestion-sidebar.tsx, src/app/login/page.tsx, src/app/settings/page.tsx`
- **[HIGH]** The app-wide keyboard model is exactly two chords: ⌘K (palette) and ⌘B (sidebar). No hotkey library, no shortcut help panel / '?' cheatsheet, no single-key navigation, no list navigation (j/k, arrow-through-rows), no keyboard actions (create load, mark paid, assign driver). The palette only navigates — it exposes no commands.
  - *Benchmark:* Linear's entire product is keyboard-driven: G+D go-to, single-key actions per context, ? opens a searchable shortcut cheatsheet; Stripe Dashboard ships a shortcuts panel and keyboard-first tables.
  - Evidence: `src/components/command-palette.tsx:58-67 and src/components/app-shell.tsx:64 are the only global key handlers in src (grep keydown/metaKey); no hotkey dep in package.json besides cmdk`
- **[HIGH]** Interactive tables are mouse-only: DataTable rows with onRowClick get cursor-pointer but no tabIndex, no role=button/link, no Enter/Space handler — keyboard users cannot open the drill-down a row leads to. Sortable headers are raw onClick on <th> with no <button> wrapper, no aria-sort, and are unreachable by Tab.
  - *Benchmark:* Stripe/Datadog tables make rows focusable with Enter-to-open, expose aria-sort on sortable columns, and render header sorters as real buttons.
  - Evidence: `src/components/ui/data-table.tsx:253-269 (th onClick, no aria-sort) and 306-309 (TableRow onClick, no tabIndex/keydown)`
- **[HIGH]** The core load-ingestion review form labels most fields by placeholder only: loadNumber, vehicleInfo, VIN, origin, destination, and both street-address inputs have no <label> wrapper and no aria-label — labels vanish once filled and are invisible to screen readers. Fails WCAG 1.3.1/3.3.2 in the product's primary data-entry flow.
  - *Benchmark:* Stripe Dashboard never uses placeholder-as-label; every field has a persistent visible label bound to the control.
  - Evidence: `src/components/ingestion/load-review-form.tsx:137, 149-150, 160-161, 166-167 (bare inputs with placeholder only; contrast with the labeled fields at 151, 182-196)`
- **[MEDIUM]** Kanban cards cannot be OPENED by keyboard: Enter/Space on a card is consumed by dnd-kit's KeyboardSensor to start a drag, and the details drawer is wired only to onClick — so a keyboard user can move a load between lanes but can never view or edit it from the board.
  - *Benchmark:* Linear's board cards separate 'open' (Enter) from 'move' (explicit grab shortcut/menu); at minimum an Enter-opens/Space-drags split or a card-level context menu is expected.
  - Evidence: `src/components/dispatch-board-kanban.tsx:387-398 — DraggableCard spreads dnd-kit listeners and uses onClick={() => onOpen(load.id)} with no onKeyDown`
- **[MEDIUM]** No skip-to-content link anywhere (sidebar nav + header precede content with no bypass — WCAG 2.4.1), and landmark structure is invalid: BillingView and DispatchBoard each render their own <main> INSIDE AppShell's <main>, producing nested main landmarks that scramble screen-reader rotor navigation.
  - *Benchmark:* Stripe and Linear ship a visually-hidden skip link as the first tab stop and exactly one main landmark per page.
  - Evidence: `grep 'skip' across src returns nothing; src/components/app-shell.tsx:131 <main> wraps src/components/billing-view.tsx:466 <main> and src/components/dispatch-board.tsx:381 <main>`
- **[MEDIUM]** Focus-indicator holes that violate the repo's own documented ring rule: the billing due-date input uses `outline-none focus:ring-0` and the invoice-status select uses `focus:outline-none` with no focus-visible replacement — keyboard focus is fully invisible on the two most-used inline editors in billing; same pattern on contact-book's filter select and dispatch-inline's search input.
  - *Benchmark:* Stripe never removes focus indication; globals.css:43-46 itself warns an invisible focus ring is a WCAG failure.
  - Evidence: `src/components/billing-view.tsx:168 and :186; src/components/contact-book.tsx:182; src/components/dispatch-inline.tsx:92`
- **[MEDIUM]** Billing's Weekly Billing ⇄ Customers/AR switcher is styled as tabs but built as aria-pressed toggle buttons — no role=tablist/tab, no aria-selected, no aria-controls, no arrow-key roving tabindex.
  - *Benchmark:* Linear/Stripe use real tab semantics (Radix Tabs or equivalent) with arrow-key navigation for any tab-styled control.
  - Evidence: `src/components/billing-view.tsx:433-447`
- **[LOW]** Async-result announcements lean entirely on sonner's defaults: only two role=status regions exist app-wide (route loading + query-state), no aria-live region for mutation outcomes, table refreshes, or the ops-status chip changing state; error toasts are announced at polite, not assertive, priority.
  - *Benchmark:* Datadog/Linear announce async completions and failures via managed live regions; Stripe pairs toasts with assertive announcements for errors.
  - Evidence: `src/components/ui/sonner.tsx (stock wrapper, no live-region config); src/app/loading.tsx:8; src/components/ui/query-state.tsx:41; src/components/app-shell.tsx OpsStatusChip has no live region`
- **[LOW]** Shortcut affordances are Mac-only and slightly hacky: the header chip hardcodes the '⌘K' glyph (Windows/Linux users see a symbol that means nothing) and opens the palette by dispatching a synthetic KeyboardEvent; no per-platform modifier detection anywhere.
  - *Benchmark:* Linear/Stripe detect platform and render Ctrl vs ⌘ in every kbd hint.
  - Evidence: `src/components/command-palette.tsx:231-241`
- **[LOW]** No automated a11y safety net: no eslint-plugin-jsx-a11y beyond what eslint-config-next bundles, no axe/pa11y/storybook a11y tests, so the recent hand-done contrast/ARIA work has nothing preventing regression.
  - *Benchmark:* Top-tier teams gate CI on axe-core smoke runs and jsx-a11y lint; Stripe runs automated AA checks per PR.
  - Evidence: `/Users/usaidkhujaev/BillingClerk/eslint.config.mjs (only next core-web-vitals + ts); grep jsx-a11y/axe in package.json returns nothing`

<details><summary>Files examined (20)</summary>

- `/Users/usaidkhujaev/BillingClerk/src/lib/hooks/use-focus-trap.ts`
- `/Users/usaidkhujaev/BillingClerk/src/components/load-drawer.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/drill-down-drawer.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/dispatch-board-kanban.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/command-palette.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/app-shell.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/billing-view.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/data-table.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/sonner.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/dialog.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/input.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ingestion/load-review-form.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/contact-book.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/dispatch-inline.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/globals.css`
- `/Users/usaidkhujaev/BillingClerk/src/app/loading.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/login/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/billing/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/query-state.tsx`
- `/Users/usaidkhujaev/BillingClerk/eslint.config.mjs`

</details>


## Responsive design & mobile usability — Grade: D

**Summary:** This is a desktop-only application with cosmetic responsive grids sprinkled into a shell that never adapts: the sidebar is a permanently-rendered 224px sticky rail with no hamburger, sheet, or breakpoint behavior, so at 375px the content area collapses to ~150px and every operational route is unusable. The stated persona 'owners check phones' is unserved — the primary New Load drawer is a fixed 480px panel that overflows the viewport, the 11-column dispatch table has only naive horizontal scroll, and kanban drag has no touch sensor. Against Stripe Dashboard's full mobile parity or Linear's sidebar-to-bottom-sheet responsive IA, this fails the buyer's phone test on the first screen.

### Strengths

- Dashboard KPI and analysis zones use genuine multi-tier responsive grids (grid-cols-2 md:grid-cols-3 2xl:grid-cols-6; grid-cols-1 md:grid-cols-4; grid-cols-1 lg:grid-cols-2), with an explicit code comment reasoning about tile min-widths per breakpoint
  - Evidence: `src/app/page.tsx:359-367, 423, 449; src/components/dashboard-analysis.tsx:83, 99, 200`
- Dialog primitives follow the shadcn responsive pattern correctly: w-full max-w-[calc(100%-2rem)] sm:max-w-sm content, and footers stack flex-col-reverse on mobile then sm:flex-row
  - Evidence: `src/components/ui/dialog.tsx:64, 110; src/components/ui/alert-dialog.tsx:61, 94`
- InfoHint deliberately uses click-to-open Radix Popover instead of hover 'so touch works' — one of the few explicit touch considerations in the codebase
  - Evidence: `src/components/ui/info-hint.tsx:14-16`
- The Table primitive wraps every table in an overflow-x-auto container, so wide tables pan rather than break layout; DataTable headers are sticky within the scrolling ancestor
  - Evidence: `src/components/ui/table.tsx:9-12; src/components/ui/data-table.tsx:262-267`
- Load drawer caps its width at the viewport (w-[520px] max-w-[92vw]) and drill-down drawer uses w-full max-w-2xl, so these two panels degrade acceptably on narrow screens
  - Evidence: `src/components/load-drawer.tsx:138; src/components/drill-down-drawer.tsx:211`
- Login page is a centered w-full max-w-[420px] card with h-14 (56px) auth buttons — the one screen that genuinely works on a phone with proper touch targets
  - Evidence: `src/app/login/page.tsx:66, 85`
- Settings and several sections collapse grids at breakpoints (col-span-12 md:col-span-3/9 settings nav; grid-cols-1 sm:grid-cols-3 filter/form rows)
  - Evidence: `src/app/settings/page.tsx:613-637; src/components/settlements-section.tsx:294; src/components/drivers-section.tsx:221; src/components/customers-section.tsx:378, 427`

### Gaps

- **[HIGH]** No mobile navigation exists at all: AppShell renders a sticky h-screen sidebar at w-56 (w-16 collapsed) unconditionally, with no hamburger, no sheet, no breakpoint hiding — a repo-wide grep for hidden/shown-at-breakpoint patterns (md:hidden, hidden md:flex, etc.) returns zero matches. At 375px the content area is ~151px wide; every route inside the shell is structurally broken on phones.
  - *Benchmark:* Linear collapses its sidebar into a hamburger-triggered sheet and moves primary nav to a bottom bar on mobile; Stripe Dashboard has a fully separate mobile IA with a slide-over menu. Retool and Datadog both swap persistent rails for overlay drawers below ~1024px.
  - Evidence: `src/components/app-shell.tsx:98-102 (aside className has no responsive classes); grep across src/ confirms zero md:hidden/hidden-md patterns`
- **[HIGH]** The primary 'New Load' ingestion drawer is fixed w-[480px] with no max-width — on a 375px phone it renders 105px off-screen, making the app's single most important action physically unusable on mobile.
  - *Benchmark:* Stripe's mobile panels are w-full bottom sheets or full-screen takeovers; Linear's creation modal goes full-screen below sm. Even the sibling load-drawer.tsx in this repo got max-w-[92vw]; this one was missed.
  - Evidence: `src/components/ingestion-sidebar.tsx:338 (className="fixed right-0 top-0 bottom-0 w-[480px] ...")`
- **[HIGH]** Zero JavaScript-level viewport awareness anywhere in src: no matchMedia, useMediaQuery, window.innerWidth, or container queries. No component can change behavior (vs. merely reflow) by screen size — tables can't become cards, drawers can't become sheets, the kanban can't become a swipeable single column.
  - *Benchmark:* Linear and Stripe both branch component trees on viewport (list-to-card, modal-to-sheet); Datadog swaps dense widgets for stacked mobile variants.
  - Evidence: `grep -rn 'matchMedia|useMediaQuery|window.innerWidth|touch-action|TouchSensor' src/ returns nothing`
- **[HIGH]** Dispatch table renders 11 columns with whitespace-nowrap forced on every th/td, and the only small-screen strategy is horizontal panning inside whatever sliver the fixed sidebar leaves — no column priority, no responsive column hiding defaults, no card/list fallback. Same for billing DataTable consumers.
  - *Benchmark:* Stripe Dashboard converts its payments table into a stacked two-line list on mobile; Attio collapses to priority columns with an overflow row expander; Linear reduces list density and hides metadata columns below breakpoints.
  - Evidence: `src/components/dispatch-board.tsx:397-408 (11 TableHeads); src/components/ui/table.tsx:73, 86 (whitespace-nowrap on TableHead/TableCell); src/components/ui/data-table.tsx has no responsive column logic`
- **[HIGH]** Kanban drag-and-drop is touch-hostile: dnd-kit is configured with only PointerSensor (5px distance) + KeyboardSensor — no TouchSensor with press-delay and no touch-action CSS anywhere, so on a touchscreen a drag attempt fights the scroll gesture. The column rail is flex min-w-max with fixed w-[340px] columns and no scroll-snap, so a phone shows ~40% of one column.
  - *Benchmark:* Linear's mobile board uses long-press-to-drag with haptic-style delay and scroll-snap column paging; dnd-kit's own docs prescribe TouchSensor { delay: 250 } + touch-action: manipulation for touch support.
  - Evidence: `src/components/dispatch-board-kanban.tsx:178-180 (useSensors PointerSensor/KeyboardSensor only), 272-279 (overflow-x-auto, min-w-max, w-[340px] shrink-0)`
- **[MEDIUM]** Touch targets are systematically below the 44px minimum: Button default h-8 (32px), sm h-7 (28px), xs h-6 (24px), icon size-8; table pagination/columns/export controls h-8; the dispatch row expand chevron is size-7 (28px); the sidebar collapse caret is a bare 16px icon button. No touch-size variant exists.
  - *Benchmark:* Stripe and Linear keep all touch-reachable controls at 44x44 effective hit area (visual size can be smaller with padded hit slop); Apple HIG/Material both mandate 44-48px.
  - Evidence: `src/components/ui/button.tsx:26-32; src/components/ui/data-table.tsx:349, 360, 391; src/components/dispatch-load-row.tsx:166; src/components/app-shell.tsx:110-112`
- **[MEDIUM]** Page containers hardcode desktop chrome with no responsive padding: px-8 py-10 max-w-[1600px] on dispatch/billing, px-8 py-12 on settings, px-8 on the global header — 64px of fixed horizontal padding consumes 17% of a 375px screen before content starts.
  - *Benchmark:* Stripe/Linear use stepped container padding (px-4 sm:px-6 lg:px-8) as table stakes; Tailwind's own container defaults do this.
  - Evidence: `src/components/dispatch-board.tsx:303, 380; src/components/billing-view.tsx:430, 465; src/app/settings/page.tsx:611; src/app/reports/page.tsx:312; src/components/app-shell.tsx:136`
- **[MEDIUM]** Several data zones use fixed multi-column grids with no breakpoint collapse: billing pipeline KPI row is grid-cols-3 always, kanban loading skeleton grid-cols-4 always, settings QBO field grid grid-cols-2 always — these crush to unreadable widths on small screens even where parents reflow.
  - *Benchmark:* Datadog/Stripe KPI strips stack to 1-2 columns below md; every stat row in those products has an explicit mobile arrangement.
  - Evidence: `src/components/billing-pipeline.tsx:139; src/components/dispatch-board.tsx:50; src/app/settings/page.tsx:355`
- **[MEDIUM]** Drawers never become full-screen sheets on mobile — all three panels are right-anchored slide-ins designed for desktop (load-drawer at 92vw still shows a sliver of dimmed background instead of committing to full-screen; internal paddings/footers are not adapted).
  - *Benchmark:* Linear opens issue detail as a full-screen view on mobile; Stripe uses bottom sheets for record detail; the sliver-of-backdrop pattern at <480px is a recognized anti-pattern.
  - Evidence: `src/components/load-drawer.tsx:138; src/components/drill-down-drawer.tsx:211; src/components/ingestion-sidebar.tsx:338`
- **[LOW]** No viewport or media-query hygiene: no viewport export anywhere (relying silently on Next's injected default), no viewport-fit for notched devices, and globals.css contains zero @media rules — not even prefers-reduced-motion despite framer-motion animations throughout.
  - *Benchmark:* Top-tier products ship explicit viewport config (viewport-fit=cover, theme-color) and honor prefers-reduced-motion in their token layer.
  - Evidence: `src/app/layout.tsx:16-19 (metadata only, no viewport export); src/app/globals.css (only @custom-variant dark at line 4, no @media)`
- **[LOW]** Global header actions (ops chip, command-palette trigger, +New Load, account menu) sit in a single justify-end row with no wrap or priority collapse; on narrow widths they overflow or crush, and the ops chip's title-attribute tooltip detail is unreachable on touch.
  - *Benchmark:* Stripe collapses header actions into an overflow menu below md; title-attribute tooltips are replaced with tappable popovers.
  - Evidence: `src/components/app-shell.tsx:136-143, 207-217 (title attr on non-interactive div)`

<details><summary>Files examined (27)</summary>

- `/Users/usaidkhujaev/BillingClerk/src/components/app-shell.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/layout.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/globals.css`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/table.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/data-table.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/dialog.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/alert-dialog.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/button.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/info-hint.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/dispatch-board.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/dispatch-board-kanban.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/dispatch-load-row.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/dispatch-filter-bar.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/billing-view.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/billing-pipeline.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/load-drawer.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/drill-down-drawer.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ingestion-sidebar.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/command-palette.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/dashboard-analysis.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/customers-section.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/drivers-section.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/settlements-section.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/reports/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/settings/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/login/page.tsx`

</details>


## Visual polish & micro-interactions — Grade: B-

**Summary:** The app interior shows genuinely deliberate craft — a tuned button primitive with press feedback, one shared spring for all three drawers, optimistic updates with rollback, a Stripe-adjacent revenue chart, and engineered KPI-tile alignment. But the polish is not systemic: there are no motion tokens or reduced-motion support, two icon libraries with ad-hoc stroke weights, four different active-press treatments, an unanimated hand-rolled account menu, a generic root spinner, and a login page in a completely different (AI-template) visual dialect. A design-literate buyer would recognize real intent but would not mistake it for Linear or Stripe.

### Strengths

- One consistent drawer motion grammar: all three overlays (load drawer, drill-down drawer, ingestion sidebar) use the identical overlay fade + spring slide-in (type: spring, damping: 30, stiffness: 300), which is Linear-style restraint in practice
  - Evidence: `src/components/drill-down-drawer.tsx:194-206, src/components/load-drawer.tsx:125-133, src/components/ingestion-sidebar.tsx:326-337`
- Button primitive has a complete interaction-state matrix: hover per variant, focus-visible ring deliberately tuned to 3.62:1 contrast, active:translate-y-px press feedback, aria-expanded and aria-invalid states, disabled handling
  - Evidence: `src/components/ui/button.tsx:8-24; ring rationale at src/app/globals.css:43-46`
- RevenueTrendChart is near the enterprise data-viz bar: theme-token series colors, gradient area fills, custom tooltip styled to the card aesthetic (backdrop-blur, tabular figures), axis ticks off, loading/error/empty states share one ChartCard shell, and a false '-100% collapse' delta is deliberately suppressed
  - Evidence: `src/components/RevenueTrendChart.tsx:81-89, 125-152, 218-266`
- Perceived performance is engineered, not accidental: optimistic load edits with snapshot rollback (money edits deliberately non-optimistic), recharts sparkline lazy-loaded with a height-reserving placeholder, sidebar collapse persisted in a cookie so first paint renders at the right width with no flash
  - Evidence: `src/lib/hooks/use-loads.ts:334-451, src/components/stat-card.tsx:11-14, src/components/app-shell.tsx:11-13,50-51`
- Kanban drag craft: in-place original ghosts to opacity-30 (lane never collapses mid-drag), DragOverlay clone lifts with scale-[1.03] + shadow-lg, droppable cells paint a live border-primary/bg-primary/5 isOver highlight
  - Evidence: `src/components/dispatch-board-kanban.tsx:354-357, 396-414`
- Deterministic table skeleton — shimmer bar widths derived from row/col index (not Math.random) so the skeleton never jitters between renders; extracted into a shared query-state module replacing per-page one-off spinners
  - Evidence: `src/components/ui/query-state.tsx:20-60`
- Consistent spacing rhythm on the dashboard: a single gap-6 / p-6 grid system, and StatCard reserves exact label/caret/sparkline heights so KPI values and sparklines align to the same Y across every tile in a row
  - Evidence: `src/app/page.tsx:323-449, src/components/stat-card.tsx:61-92,118-126`
- Typographic polish for money: tabular-nums .num/.money-display utilities and Inter-style feature settings applied globally so figures never jitter column-to-column
  - Evidence: `src/app/globals.css:142-168`

### Gaps

- **[HIGH]** The login page is a different product visually: rounded-[40px] glass card, blur-blob ambience, ALL-CAPS bold letterspaced microcopy ('PROPRIETARY DISPATCH INTELLIGENCE INTERFACE'), an 0.8s hero entrance, h-14 rounded-[22px] buttons (vs h-8 rounded-lg inside the app), and two dead href='#' footer links (Documentation, Infrastructure Status). This is the buyer's first screen and it reads AI-template, not the restrained app interior
  - *Benchmark:* Linear and Stripe login/auth screens use the exact same type scale, radius, and motion language as the product; no dead links, entrances ~200ms
  - Evidence: `src/app/login/page.tsx:55-130 (rounded-[40px] at 69, duration 0.8 at 65, '#' links at 124-127)`
- **[MEDIUM]** Zero reduced-motion support: no useReducedMotion, no motion-reduce/motion-safe variants, no prefers-reduced-motion media query anywhere in src — drawers, login entrance, spinners and pulses all play unconditionally
  - *Benchmark:* Linear, Stripe, and Datadog gate every non-essential animation behind prefers-reduced-motion; framer-motion's useReducedMotion makes this a one-line fix per surface
  - Evidence: `grep for useReducedMotion|prefers-reduced-motion|motion-reduce across src returns nothing; framer entrances at src/app/login/page.tsx:62-65, drawers per above`
- **[MEDIUM]** No motion token system — durations and easings are ad hoc per file: 0.8s cubic-bezier on login, 0.2s on settings tab switch, duration-100 on dialogs, duration-200 on the sidebar width, and the drawer spring config is copy-pasted verbatim into three files; globals.css @theme defines color/radius tokens but nothing for motion
  - *Benchmark:* Top-tier products tokenize a duration/easing scale (e.g. --duration-fast/--ease-out-quart) and a shared spring preset, so motion feels like one system
  - Evidence: `src/app/globals.css:82-140 (no motion tokens); src/app/login/page.tsx:65 vs src/app/settings/page.tsx:644 vs src/components/ui/dialog.tsx:42,64 vs src/components/app-shell.tsx:100; spring duplicated in drill-down-drawer.tsx:206, load-drawer.tsx:133, ingestion-sidebar.tsx:337`
- **[MEDIUM]** Account menu is a hand-rolled div dropdown: pops in/out with no animation at all (plain conditional render), no arrow-key navigation or typeahead, manual outside-click/Escape wiring — visibly cruder than the animated dialogs and drawers next to it
  - *Benchmark:* Linear/Stripe use an animated, fully keyboard-navigable menu primitive (Radix DropdownMenu with fade/zoom in ~100-150ms)
  - Evidence: `src/components/account-menu.tsx:22-37 (manual listeners), 71-95 (unanimated conditional render)`
- **[MEDIUM]** Two icon libraries and inconsistent stroke weights: Phosphor everywhere except lucide-react in dialog.tsx (XIcon) and sonner.tsx toast icons; Phosphor weight prop is chosen ad hoc per call site (weight='light' vs 'bold' mixed across 85 usages), so icon optical weight varies row to row
  - *Benchmark:* Benchmark products ship exactly one icon set at one stroke weight/size scale (Linear: custom 16px set; Stripe: single-weight set)
  - Evidence: `src/components/ui/dialog.tsx and src/components/ui/sonner.tsx:5 import lucide-react; grep shows 85 scattered weight= props, e.g. weight='light' app-shell.tsx:90 vs weight='bold' stat-card.tsx:88`
- **[MEDIUM]** Active-press feedback is inconsistent across the product: the Button primitive uses active:translate-y-px, but bespoke buttons use active:scale-95 (settings), active:scale-[0.98] (login, chart retry), and active:scale-[0.99] (ingestion forms) — four different press behaviors
  - *Benchmark:* Linear uses one press treatment everywhere because every interactive element goes through the same primitive
  - Evidence: `src/components/ui/button.tsx:8 vs src/app/settings/page.tsx:216,343 vs src/app/login/page.tsx:85 vs src/components/RevenueTrendChart.tsx:183 vs src/components/ingestion/capture-panel.tsx:99`
- **[MEDIUM]** Many surfaces bypass the Button primitive entirely with raw <button> + bespoke classes (data-table pagination/export/columns, chart retry, settings save/delete, command-palette trigger), which is exactly how the press/hover inconsistencies above keep regenerating
  - *Benchmark:* Retool/Linear route all buttons through one component; bespoke buttons are a design-review flag
  - Evidence: `src/components/ui/data-table.tsx:360,388-411; src/components/RevenueTrendChart.tsx:181-186; src/app/settings/page.tsx:216; src/components/command-palette.tsx:229-243`
- **[LOW]** Chart series colors are read from CSS vars once at module scope (const GROSS/NET at import time), so if the theme flips to dark after load, the chart keeps light-mode colors until a full reload — undermining the dark-mode chart palette the tokens went to effort to define
  - *Benchmark:* Stripe-grade charts resolve theme colors reactively (per-render or via CSS variables passed directly to SVG attributes)
  - Evidence: `src/components/RevenueTrendChart.tsx:38-39 (module-level cssVar calls) vs dark-mode chart tokens at src/app/globals.css:204-208`
- **[LOW]** Root route loading state is a generic centered spinner, not a layout-shaped skeleton — despite the codebase already owning a good TableSkeleton; first paint on every route transition shows a bare spinner in a blank canvas
  - *Benchmark:* Linear and Stripe skeleton the actual page shell (sidebar, header, card outlines) so the loading state previews the layout
  - Evidence: `src/app/loading.tsx:6-13 vs src/components/ui/query-state.tsx:26-60`
- **[LOW]** No avatar/identity system: the account button shows initials or a generic User glyph in a plain gray circle; drivers, contacts, and activity rows have no avatar treatment at all (no deterministic color hashing, no image support)
  - *Benchmark:* Linear/Attio assign each user/contact a stable color-hashed avatar used consistently in menus, rows, and assignee chips — a key 'who did what' scanning affordance
  - Evidence: `src/components/account-menu.tsx:64-68; no Avatar component exists in src/components/ui/`
- **[LOW]** No layout/reorder animation on collections: kanban cards snap into place on drop (no drop-settle animation configured on the DragOverlay), table rows and lists have no enter/exit or FLIP transitions; framer-motion is installed but used only on 6 files (3 drawers, login, settings tabs)
  - *Benchmark:* Linear animates card settle and list reorder with layout animations (~150ms), which is a large share of its perceived-quality signature
  - Evidence: `src/components/dispatch-board-kanban.tsx:376-443 (no motion/layout props); motion. usage limited to the 6 files listed by grep`

<details><summary>Files examined (23)</summary>

- `/Users/usaidkhujaev/BillingClerk/src/app/globals.css`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/button.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/card.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/table.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/dialog.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/data-table.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/query-state.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/sonner.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/stat-card.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/RevenueTrendChart.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/dispatch-board-kanban.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/dispatch-load-row.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/app-shell.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/account-menu.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/command-palette.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/drill-down-drawer.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/load-drawer.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ingestion-sidebar.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/login/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/settings/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/loading.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/lib/hooks/use-loads.ts`

</details>


## Enterprise B2B table-stakes UX features — Grade: C+

**Summary:** A handful of genuinely enterprise-grade pieces exist — full invite/member management, a real ⌘K palette, per-entity audit history, CSV/column-persistence tables, a custom report builder, and a well-executed ⓘ help system. But the buyer-facing table stakes fail in clusters: zero role-based UI gating (every role sees admin controls and learns via error toast), no invoice/settlement document output of any kind (no PDF, no print CSS) in a product literally named BillingClerk, no integration connect UI for the QuickBooks/Telegram backends that exist, toast-only notifications, no onboarding, dead placeholder buttons ("Reset Password", "2FA Settings") and href="#" footer links. A Samsara/Stripe-literate buyer would find the seams within ten minutes.

### Strengths

- Complete team management UI: invite by email with role select, revoke pending invites, change member roles inline, suspend/reinstate, remove member with confirm dialogs, and a copy-link fallback toast when email isn't configured
  - Evidence: `src/app/settings/page.tsx:387-576 (TeamSection; invite link fallback at 427-435)`
- Invite acceptance flow validates the token BEFORE OAuth and shows distinct copy for missing/invalid/used/expired states — no dead-link round trips through Google
  - Evidence: `src/app/accept-invite/page.tsx:26-70 (ValidState machine + COPY map)`
- Per-entity audit trail surfaced to users: collapsible who-did-what history in the load drawer, lazily fetched, backed by a tenant-scoped read API; settlement voids require a reason 'kept for audit'
  - Evidence: `src/components/load-drawer.tsx:342-348; src/app/api/audit/route.ts; src/components/settlements-section.tsx:462`
- Global ⌘K command palette (cmdk) searching pages, loads, brokers, drivers, with lazy data fetching, kbd-hint footer, and a visible trigger chip in the top bar; ⌘B sidebar collapse persisted in a cookie for flash-free first paint
  - Evidence: `src/components/command-palette.tsx:53-244; src/components/app-shell.tsx:41-71`
- In-app help via a systematic ⓘ InfoHint (Radix Popover, keyboard-accessible, {what, why} plain-English copy centralized in one file) applied across dashboard cards, charts, pipeline, and call list
  - Evidence: `src/components/ui/info-hint.tsx:19-69; src/lib/dashboard-hints.ts; used in stat-card.tsx, RevenueTrendChart.tsx, ar-aging-bar.tsx, billing-pipeline.tsx, overdue-call-list.tsx`
- Data export is real: shared DataTable has CSV export (RFC-4180 escaping, per-column meta.export converting cents to decimal dollars), column show/hide, and localStorage-persisted sort/visibility; plus a full custom report builder with saved templates and CSV export
  - Evidence: `src/components/ui/data-table.tsx:79-86,387-397; src/components/customers-section.tsx:197-199; src/app/reports/page.tsx:1-60`
- Header ops-status trust chip polls job/QBO-sync health every 60s — an 'is anything silently broken' signal Datadog-style buyers expect
  - Evidence: `src/components/app-shell.tsx:179-219`
- Sign-out UX is deliberate: account menu + settings both clear the React Query cache before redirect to prevent cross-tenant data flash on shared browsers
  - Evidence: `src/components/account-menu.tsx:39-50; src/app/settings/page.tsx:329-341`

### Gaps

- **[HIGH]** No role-based UI gating anywhere in the frontend. No component reads the viewer's role to hide or disable controls: a dispatcher or read-only user sees the full Team & Access tab (invite, change-role, suspend, remove buttons) and the API Vault key inputs, and only discovers they lack permission via a server error toast after acting. /api/me's role is fetched solely to render a cosmetic permissions badge grid.
  - *Benchmark:* Linear and Stripe Dashboard hide admin-only settings sections entirely for non-admins, or render them disabled with an explanatory 'ask your admin' state — permission failures never surface as post-click API errors
  - Evidence: `src/app/settings/page.tsx:283-306,350-363 (role used for display only); grep for role checks in src/components returns zero UI-gating hits; settings tabs at 615-634 render unconditionally`
- **[HIGH]** No invoice or settlement DOCUMENT output. 'Generating an invoice' only allocates an INV-YYYYMM-NNNN number, sets a due date, and optionally pushes to QBO — there is no PDF, no printable view, no email-to-broker, no window.print or @media print rule anywhere in the codebase. Same for driver settlement statements: table + CSV only, nothing a driver can be handed.
  - *Benchmark:* Stripe generates a hosted invoice page + branded PDF for every invoice; every commercial TMS (Samsara/Motive-adjacent billing tools) produces printable invoices and driver settlement sheets as the core artifact
  - Evidence: `src/lib/invoice.ts:1-13; src/app/api/invoices/route.ts:1-14; repo-wide grep for window.print / @media print / pdf renderer returns nothing UI-facing`
- **[HIGH]** No integration connect UI despite the backends existing. /api/qbo/connect and /api/qbo/callback exist, but the Settings 'API & Integrations' tab contains only two AI-key inputs (Gemini, OpenRouter) — no 'Connect QuickBooks' button, no connection status, no disconnect, no sync history. The Telegram bot has zero UI surface at all.
  - *Benchmark:* Stripe/Datadog/Attio ship an integrations gallery: OAuth connect button, connected-as identity, health status, last-sync time, and disconnect — never a bare API route the user must know the URL of
  - Evidence: `src/app/settings/page.tsx:241-252 (only GEMINI_API_KEY/OPENROUTER_API_KEY inputs); src/app/api/qbo/connect exists; grep for QuickBooks/Telegram in components returns only the status-chip tooltip (app-shell.tsx:205)`
- **[HIGH]** No notification center — the app is toast-only (sonner, top-right, ephemeral). Failed background jobs surface only through the header status chip, which is documented as 'deliberately non-interactive: the full detail lives elsewhere' — but no such detail surface exists in the UI (no jobs page, no inbox, no bell).
  - *Benchmark:* Linear has a persistent inbox; Datadog has an events/alerts feed; Stripe has a notifications list — missed toasts are recoverable, and failures are clickable through to the failing object
  - Evidence: `src/app/providers.tsx:35 (Toaster is the only notification surface); src/components/app-shell.tsx:173-179 (non-interactive chip comment)`
- **[MEDIUM]** No onboarding or first-run experience. A brand-new org lands on the dashboard with generic zero-states; the only guidance is the dispatch empty-state line 'Add a load or scan a rate con to get started'. No setup checklist (invite team → add drivers → add broker → first load → connect QBO), no sample data, no tour.
  - *Benchmark:* Linear seeds a workspace and runs a guided checklist; Stripe shows an activation task list until the account is fully set up; Retool ships templates — multi-seat products treat the first 10 minutes as a product surface
  - Evidence: `src/components/empty-state.tsx (generic icon+title+action); src/components/dispatch-board.tsx:436; repo grep for onboarding/welcome/checklist returns nothing`
- **[MEDIUM]** Dead placeholder controls and fake links shipped in production UI: 'Reset Password' and '2FA Settings' are permanently cursor-not-allowed buttons (and 2FA does not exist at all); the login page footer links 'Documentation' and 'Infrastructure Status' are href="#". There is no in-app docs/help center or support entry point beyond the ⓘ hints.
  - *Benchmark:* Top-tier products never render non-functional controls — features are hidden until real; Stripe/Datadog link every surface to real docs and offer 2FA/passkeys as a security baseline for a multi-seat financial product
  - Evidence: `src/app/settings/page.tsx:325-326; src/app/login/page.tsx:124-126`
- **[MEDIUM]** Session-expiry UX is unhandled. requestJson has no 401 branch — an expired session mid-use turns every query/mutation into a generic 'Request failed (401)' error state; auth is checked only once on page mount via client-side authClient.getSession, so the user is never redirected back to /login until a hard navigation.
  - *Benchmark:* Stripe and Linear intercept auth expiry globally and redirect to sign-in (or show a re-auth modal) preserving the return URL — never a wall of failed-request errors
  - Evidence: `src/lib/hooks/request-json.ts:21-26 (no 401 handling); src/app/settings/page.tsx:589-599 (mount-only check); grep for 401/unauthorized in components and hooks returns zero handlers`
- **[MEDIUM]** No org/company profile or branding settings: no company name, logo, address, MC/DOT number, invoice header/branding anywhere in Settings — and no theming at all. A .dark token set exists in globals.css and sonner reads next-themes, but no ThemeProvider is mounted and no toggle exists, so dark mode is unreachable dead code.
  - *Benchmark:* Attio/Linear expose workspace name/logo settings and light/dark/system theme; billing products let orgs brand their invoices (logo, remit-to address)
  - Evidence: `src/app/settings/page.tsx:586 (tabs are only profile/team/api); src/app/globals.css:183 (.dark block); src/app/providers.tsx (no ThemeProvider); src/components/ui/sonner.tsx:8 (useTheme with no provider)`
- **[LOW]** Zero i18n readiness: no i18n library in the dependency tree, every string hardcoded in JSX, lang="en" fixed, currency/date formatting bespoke — plus tone-breaking emoji used as UI iconography in the AI-tier picker (🆓 ⚖️ ✨).
  - *Benchmark:* Enterprise SaaS at this tier externalizes strings (even if English-only at launch) and never uses emoji as functional iconography in settings
  - Evidence: `grep for i18n/next-intl/useTranslation across src and package.json returns nothing; src/app/layout.tsx:28; src/app/settings/page.tsx:53-55`
- **[LOW]** Audit trail is per-record only — there is no org-wide activity-log page an admin can review (the API explicitly refuses 'an unbounded org-wide log dump'), and member rows show no last-active/joined metadata.
  - *Benchmark:* Stripe and Datadog ship a filterable org-wide audit log (who, what, when, IP) as an admin compliance surface; Linear shows member activity metadata
  - Evidence: `src/app/api/audit/route.ts:20-24; src/app/settings/page.tsx:528-552 (member rows: email/status/role only)`
- **[LOW]** Keyboard-shortcut discoverability is partial: ⌘K has a visible chip and the palette footer shows ↑↓/↵/esc, but ⌘B lives only in a hover tooltip, there is no '?' shortcut cheat-sheet overlay, and the ⌘ glyph is hardcoded (Windows users see Mac symbols).
  - *Benchmark:* Linear's '?' opens a full searchable shortcut reference and renders Ctrl vs ⌘ per platform
  - Evidence: `src/components/command-palette.tsx:211-215,241; src/components/app-shell.tsx:110 (title="Collapse (⌘B)")`

<details><summary>Files examined (21)</summary>

- `/Users/usaidkhujaev/BillingClerk/src/app/settings/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/login/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/accept-invite/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/layout.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/providers.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/app/reports/page.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/app-shell.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/account-menu.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/command-palette.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/empty-state.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/info-hint.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/data-table.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/ui/sonner.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/settlements-section.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/components/load-drawer.tsx`
- `/Users/usaidkhujaev/BillingClerk/src/lib/hooks/request-json.ts`
- `/Users/usaidkhujaev/BillingClerk/src/lib/dashboard-hints.ts`
- `/Users/usaidkhujaev/BillingClerk/src/lib/invoice.ts`
- `/Users/usaidkhujaev/BillingClerk/src/app/api/audit/route.ts`
- `/Users/usaidkhujaev/BillingClerk/src/app/api/invoices/route.ts`
- `/Users/usaidkhujaev/BillingClerk/src/app/globals.css`

</details>

