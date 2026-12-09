# Haulspan mobile — composition contract (coordinator spec, 2026-09-08)
Palette, radii (control 14 / card 20 / pill), 15 type roles, action-hue monopoly, shadow rationing: owner-locked in src/design/foundation.ts. Do not change tokens. Change how screens use them.

## 0. The identity in one sentence
"The app with ONE dark instrument that tells you what's next, over a quiet flat ledger." Midnight instrument = the next decision, at most one per screen, always the only object carrying the lifted blue. Everything else: flat rows on the canvas, hairline separators, ink/muted type. No card-in-card, no icon-in-tinted-tile, no badge unless it names a real exception.

## 1. Header contract (every tab + every pushed screen)
- Tabs: `headerShown={false}` and ONE component `ScreenIdentityHeader` (src/design/mobile-components.tsx). Props: eyebrow (org name, overline), title (screen noun: Today / Dispatch / My loads / Money / Pay / Team / Inbox / Account), meta (one muted line: date or count), optional trailing badge (StatusIndicator dot+word, never a filled pill). No brand bars, no telemetry, no greeting.
- Today title = "Today"; meta = "Monday, September 8". Dispatch/Work title = tab word; meta = "{n} loads" / "{n} assigned to you". Money/Pay: title = tab word; meta = period or "Nothing outstanding". Team: meta = "{n} drivers". Inbox: meta = "{n} conversations". More: title "Account".
- Pushed screens keep the NATIVE header (title only, minimal back chevron, no back label) and render NO duplicate H1. The body starts with the object (vehicle / place / amount), not an overline restating the header.
- Scrolling content must never pass under the status bar unmasked: tabs that hide the native header must use a top safe-area surface (FieldScreen already pads; Dispatch's FlashList must too).

## 2. List-row contract (one row grammar, one height family)
- Row = 60-68pt flat row: leading optional dot (StatusIndicator, 8pt), title (rowTitle), one meta line (meta, muted), trailing value (numeric, tabular) or chevron. Hairline separator, canvas background, gutter 18. No card chrome per row, no per-row shadows, no uppercase customer pill, no icon-in-square.
- Load row (Dispatch/Work): title "BC-10482 · Manheim → Raleigh"; meta "2024 BMW X5 · Marcus Reed · Jul 24–25"; trailing "$900" (numeric) and, only if real, ONE exception word in amber ("Late", "COD due", "Auction hold"). Status word (In transit / Pending / Delivered) as a muted meta prefix, not a pill.
- Queue row (driver Today): keep the numbered structure but as flat rows; number in ink, first row's number in action blue (it is the one to do).
- Ledger rows (Pay, Money, Settlement): label left, tabular amount right, hairline — the driver-earnings pattern.

## 3. Route rail: ONE primitive `<RouteRail>` in src/design/operational-components.tsx
- Two stops, 8pt dots joined by a 1pt line in `line`, labels in muted overline "PICKUP"/"DELIVERY" ONLY on detail screens (never in list rows). Colour only when a stop carries a real exception (amber) or is completed (green). Ordinary pickup/delivery = ink/muted.
- Delete the other two rail drawings (load-card.tsx is deleted; operational-components 99-139 and 281-294 collapse into RouteRail).

## 4. Signal rationing, executable
- `containerFor(tone: 'action'|'warning'|'danger'|'success'|'info'|'neutral')` → `{fill, ink, glyph}` matched pairs from the palette. Every soft container in the app uses it. `actionSoft` may only host action-coloured content (the FAB, a selected segment). Guard test: no JSX site pairs `actionSoft` fill with `warning*`/`danger*`/`success*` ink.
- Blue = the one thing to tap (FieldAction primary/instrument, links). Amber = needs you now (exception, overdue, COD due). Green = terminal good only (Delivered, Paid, Synced). Never: green cloud on "0 items synced", green "FLEET ONLINE", blue "Demo mode" pill, blue date dot, green hero slab for "nothing overdue".
- Uppercase `overline` role: at most ONE per screen (the eyebrow). Section titles use `sectionTitle` (sentence case). Kill overline soup on load detail, inspection, More, stop workspace.

## 5. Decision point: exactly one primary
- One `FieldAction` primary per screen. Secondary actions are flat `ActionRow` (label + chevron) or `InstrumentQuietAction` inside the instrument. Never two stacked full-width slabs (pti-success, stop-workspace, closeout, trip-overview).
- Disabled primary shows WHY in one muted line beneath it (already the pattern on stop workspace: keep).
- Dead controls are deleted, not explained ("Report problem" on stop workspace: either open the existing delay/problem sheet from Today's instrument or remove).

## 6. Money screens migrate to the ops vocabulary (S1)
- money-screen, office-money-screen, load-finance-screen, settlement-detail-screen, expenses-screen, cod-report-screen → FieldScreen + ScreenIdentityHeader/native header + SectionHeader + StatusIndicator + FieldAction + ActionRow. Delete signal-card.tsx, section-heading.tsx, status-pill.tsx after migration. Hero money uses `heroValue` only; status recolours a word, never the number; no green/amber hero fills.

## 7. Type + dynamic type
- Resolve the migration aliases (foundation.ts) to canonical roles; remove all ad-hoc fontSize/fontWeight literals in screens/components (inspection styles included). Add `<AppText role="...">` wrapper that applies the role and a per-role `maxFontSizeMultiplier` (display/heroValue 1.4, titles 1.6, body/meta 1.8, micro 2.0) and tabular numerals for numeric roles; migrate screens with zero coverage first (trip-overview, cod-report, expenses, office-money, load-finance, inbox, settlement-detail, pti-*).
- Extend typography-guard.test.ts to fail on `fontSize:` outside foundation.ts.

## 8. Rhythm
- Screen gutter: `mobileLayout.screenGutter` (18) everywhere; section gap `sectionGap` (26); bottom clearance `bottomClearance` (124) on every scroll container. Guard: no numeric paddingHorizontal/paddingBottom literals in `content`/`container` style keys within src/screens.

## 9. Per-screen targets (after B1 mechanical sweep)
- Today (office): header per §1; instrument = next decision (keep); below: "Loads" section as 3-4 flat rows (At risk first) + "View all" ActionRow; delete the 4-cell stat strip and "Live load data".
- Today (driver): header; instrument (keep, it is the best object in the app); PTI = a flat ActionRow "Pre-trip inspection · 12 checks · Due now" with the amber word only when due, NOT a tinted slab; queue rows flat; "Pay and COD" = two ledger rows (Active pay $2,542 / COD due $1,150 in amber word) — delete the hairline stat strip.
- Dispatch / Work: header (title + count meta + search field in `control` radius under it); segmented filter as `control` chips (keep, drop counts inside chips → put count in meta); list rows per §2; sticky nothing. Delete brand bar, risk tile.
- Load detail: native header only; body opens with vehicle line + VIN + customer; RouteRail with Call/Route quiet chips per stop; Inspection panel (keep compact/prominent split); Activity as flat rows or an honest empty line ("No activity yet"), never an amber error for empty; Notes only when present; Financials ledger rows.
- Inspection: keep step chips; delete "0 items synced" card (fold sync state into one line under the progress); progress card stays Midnight but drop the blue "INSPECTION EVIDENCE" overline and the giant "0%" — show "0 of 8 photos" + bar; photo tiles as a 2-col grid of flat `control`-radius tiles (keep); sticky primary keep, disabled until required photos + odometer, with the reason line.
- Stop workspace: keep structure; date pill → meta text; NOT INSPECTED YET pill → muted word "Not inspected" (amber only for a rejected/damaged state); one primary; Report problem → real sheet or delete.
- Pay / Money: keep driver-earnings composition; office money hero flat ink with amber overdue clause; Expenses/Statement as ActionRows.
- Inbox: one header (per §1), no FAB — compose as the trailing header action (SF square.and.pencil) ; rows flat 64pt with unread dot; empty state one line.
- Team: header with "{n} drivers" meta; rows flat 64pt: name, meta "On load BC-10482 · Raleigh" / "Off duty", trailing dot; delete the two stat numbers.
- More: header "Account"; profile as two flat lines (name, email) + role dot-word; NO Midnight slab here; sections: Availability (driver), Notifications, Shortcuts, Company, About; sign out as a plain destructive ActionRow at the bottom. Demo controls under a "Development" section with muted styling.
- Sign-in: mark + product name + one sentence + one button. Nothing else.
- PTI success: one primary ("Done"), secondary ActionRows; no streak stat.
