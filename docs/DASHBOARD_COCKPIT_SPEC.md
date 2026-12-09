This is a pure design/spec writing task. I have everything I need: the KEPT metrics, the fields-worth-adding, the CUT list, and the exact schema. No code exploration needed since the deliverable is a Markdown spec for owner review. Let me write it directly.

# BillingClerk Cockpit — Dashboard Design Spec

*Audience: owner-operator now, ops-team later. Stack: Next.js + Prisma + Neon + Recharts + TanStack Table. Money is integer cents throughout; every chart binds to a real column or an explicitly-flagged new field.*

---

## 1. Cockpit philosophy

This is not an AR report — it's the **whole car-haul business on one screen, glanceable in 10 seconds and zoomable in two clicks**: where my cash is (collected, owed, and unbilled), whether the business is growing or compressing, which trucks/brokers/lanes drive it, and what's on fire today. The cockpit answers three owner questions in descending order of money-at-risk: *Can I make payroll and is anyone slow-paying me?* → *Am I growing and is my margin holding?* → *Who and what is producing it, and where's the leak?* Every tile is either a **verdict** (a number that ends a decision) or a **worklist** (a chart whose segments are click-to-act) — nothing is on screen purely to be admired.

---

## 2. The zoom model

**Recommendation: a persistent global filter bar AND dedicated entity pages. Both, because they answer different verbs.**

### Global filter bar (top of cockpit, sticky)

```
┌──────────────────────────────────────────────────────────────────────────┐
│  [ Date range: Last 30d ▾ ]  [ Driver: All ▾ ]  [ Truck: All ▾ ]          │
│  [ Broker: All ▾ ]  [ Lane: All ▾ ]                      [ Reset ]  ●live  │
└──────────────────────────────────────────────────────────────────────────┘
```

- **Bindings:** Date range filters on `deliveryDate` (fallback `createdAt`) for trend/ops, on `paidDate` for collection metrics, on `dueDate` for aging — each metric declares its own date anchor (documented per-tile below), the bar just supplies the window. Driver → `Load.driverId`. Truck → `Driver.truckNumber` (resolves to the driverIds on that truck). Broker → `Load.customerId`. Lane → normalized `(origin,destination)` key.
- **Why a filter bar:** the owner's most common move is *"show me the same cockpit, but just for Driver X / just for Broker Y / just last week."* That's a **scope** operation — the layout shouldn't change, only the numbers. A filter bar re-scopes all 7 zones at once and keeps the mental model fixed. This is the primary interaction for an owner-operator who lives on one screen.

### Dedicated entity pages (drill targets)

Reached by clicking any bar/row (e.g., a broker bar → `/brokers/[id]`, a driver bar → `/drivers/[id]`, a lane row → `/lanes/[key]`, an AR segment → a filtered load list via the existing `resolveDrill`).

- **Why also entity pages:** some questions are *"tell me everything about THIS broker"* — its revenue trend, its open AR, its pay-velocity vs. promised terms, its lanes, contact + call button. That's a **profile**, not a filtered cockpit; cramming a broker's full story into the global view via a filter loses the contact card, the per-broker history, and the action buttons. Entity pages are where a row becomes a relationship you manage.

**Rule of thumb:** *Filter bar = "the business, sliced." Entity page = "this one thing, in full."* The filter bar is the daily driver; entity pages are where you go when a bar surprises you.

---

## 3. Layout, top to bottom

Seven zones. **HERO** = above the fold, the 10-second glance. **CORE** = one scroll down, the daily work. **SUPPORTING** = further down, weekly/strategic.

---

### ZONE 0 — Global filter bar  *(see §2)* — chrome, not a metric.

---

### ZONE 1 — Exec KPI row  *(HERO)*

The 10-second verdict. Six tiles, each with the current value, a **delta vs. prior equal window**, and (where a time series exists) a **sparkline**. Amber = call-to-action, not alarm.

```
┌─────────────────┬─────────────────┬─────────────────┬─────────────────┐
│ OUTSTANDING AR  │ UNBILLED ⚠      │ REVENUE (30d)   │ MARGIN %        │
│ $182,400        │ $24,750         │ $96,300         │ 21.4%           │
│ ▲ 6% vs prior   │ 5 loads ▸invoice│ ▲ 12% ▁▂▃▅▆▇   │ ▼ 1.8pt ▇▆▅▅▄   │
├─────────────────┼─────────────────┼─────────────────┼─────────────────┤
│ DSO (deliv→paid)│ BOOKED FORWARD  │   (zone spans full width; 6 tiles) │
│ 38 days         │ $41,200 · 14 ld │                                    │
│ ▲ 3d ▁▂▃▄▆ amber│ next 14d  ▸board│                                    │
└─────────────────┴─────────────────┴────────────────────────────────────┘
```

| Tile | Recharts | Data binding | Answers |
|---|---|---|---|
| **Outstanding AR** (hero) | KPI + value-delta only (**no sparkline** — see §5; an AR-balance-over-time line needs a per-period snapshot we don't store) | `SUM(grossRate) WHERE invoiceStatus != 'Paid'` (`outstandingAR()`, shipped) | Can I make payroll / how exposed am I? |
| **Unbilled** (hero, amber) | KPI tile, click-drills to delivered-not-invoiced list | `SUM(grossRate) WHERE status='Delivered' AND invoiceStatus NOT IN (Invoiced,Sent,Paid)` (`billingPipeline().unbilled`, shipped) | What can I invoice *today* for instant cash, no negotiation? |
| **Revenue (window)** (hero) | KPI + `<Sparkline>` (Recharts `<LineChart>` mini, no axes) | `SUM(grossRate)` over window by `deliveryDate`; delta vs prior window | Growing or shrinking? |
| **Margin %** | KPI + sparkline `<LineChart>` | `SUM(netProfit)/SUM(grossRate)` over window; delta in **points** | Is my keep-rate holding? (the rate behind the gross-vs-margin gap) |
| **DSO** | KPI + sparkline `<LineChart>` | mean of `paidDate − (deliveryDate ?? createdAt)` over loads paid in window; delta in days. **Label "delivery→paid"** (no `invoicedAt`) | Is my cash cycle healthy or am I financing brokers' float? |
| **Booked Forward** | KPI, click→Dispatcher Board | `SUM(grossRate)` + `COUNT` WHERE `status IN (Pending,InTransit)`, by expected `deliveryDate` ≤14d | Is the forward pipeline thin (go book) or fat (add a truck)? |

*Delta convention:* every delta compares the selected window to the immediately prior window of equal length. Up-is-good tiles (Revenue, Margin%, Booked) green on ▲; up-is-bad tiles (AR, DSO) amber/red on ▲.

---

### ZONE 2 — Revenue & Margin trend  *(HERO)*

The home-screen growth verdict. This is the one chart we have today — now properly surrounded.

```
┌────────────────────────────────────────────────────────────────────────┐
│  Revenue & Contribution Margin — 12 weeks            [ +12% vs prior ▲ ] │
│  $                                                                       │
│ 30k┤                                          ╭─╮      �â–² Gross (grossRate)│
│ 20k┤        ╭───╮          ╭────────────────╮â•±  ╰╮                        │
│ 10k┤────────╯   ╰──────────╯ ░░░░░░░░░░░░░░░░░░░░░╰─  ▲ Margin (netProfit)│
│  0 └──┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬─                      │
│      W1  W2  W3  W4  W5  W6  W7  W8  W9 W10 W11 W12                       │
│  the shaded gap between the two lines = the driver-pay story             │
└────────────────────────────────────────────────────────────────────────┘
```

- **Recharts:** `<AreaChart>`, two stacked-by-overlay `<Area>` series (Gross on top, Margin filled underneath; the visible gap = driver pay). 12 weekly points. A `<ReferenceLine>` optional at the prior-period average. The +/-% pill is HTML, not Recharts.
- **Binding:** shipped at `/api/analytics/revenue` — `SUM(grossRate)` and `SUM(netProfit)` bucketed into ISO weeks by `deliveryDate` (fallback `createdAt`), WoW delta. **Relabel the second series "Margin"** — `netProfit` is `gross − driverPay` (contribution), not true net.
- **Answers:** growing or shrinking, and is margin compressing under driver pay? → chase loads / raise rates / add a truck.

---

### ZONE 3 — AR command center  *(CORE — the daily cash motion)*

Three-up: the age bar, the funnel, and the call list. This is the accountant's home (and the owner's morning glance).

```
┌──────────────────────────────────┬───────────────────────────────────────┐
│ AR AGING                          │ BILLING PIPELINE                       │
│ ┌────────┬─────┬────┬───┐         │ ┌───────────┬───────────┬───────────┐  │
│ │Current │31-60│61-90│90+│  ◀stack│ │ Unbilled  │   Sent    │   Paid    │  │
│ │  $98k  │$41k │$24k│$19│         │ │  $24.7k ⚠ │   $63k    │   $441k   │  │
│ └────────┴─────┴────┴───┘         │ └───────────┴───────────┴───────────┘  │
│  green ──────────────────▶ red    │  amber ────▶ handoff to collections    │
│  click a segment = its loads      │  click a stage = its loads             │
└──────────────────────────────────┴───────────────────────────────────────┘
┌──────────────────────────────────────────────────────────────────────────┐
│ OVERDUE AR BY BROKER — today's call list                                  │
│ Broker            Overdue $   Oldest   Contact          Action            │
│ ─────────────────────────────────────────────────────────────────────────│
│ Velocity Logistics  $18,200    74d     Maria · 555-0142  [Call] [Email]   │
│ RoadRunner Auto     $11,640    61d     Dan   · 555-0199  [Call] [Email]   │
│ Apex Carriers        $7,900    43d     Sue   · 555-0177  [Call] [Email]   │
└──────────────────────────────────────────────────────────────────────────┘
```

| Tile | Tier | Recharts / component | Binding | Answers |
|---|---|---|---|---|
| **AR Aging** | hero | Horizontal 100% **stacked** `<BarChart>` (single bar, 4 ordered `<Bar>` segments green→red), per-segment click-drill (`ar-aging-bar.tsx`, shipped) | `arAging()`: `SUM(grossRate)` of open invoices bucketed by `floor(now − dueDate)` into Current/31-60/61-90/90+ | Which dollars are how old — and the 61-90/90+ segments ARE the worklist |
| **Billing Pipeline** | core | Horizontal 3-stage **stacked** `<BarChart>`, Unbilled amber, stage-drill | `billingPipeline()` (shipped): `SUM(grossRate)` split Unbilled / Sent(Invoiced+Sent) / Paid | Where is each delivered dollar stuck? (Unbilled = invoice queue) |
| **Overdue by Broker** | core | **TanStack table** (ranked, not a chart — each row is a multi-attribute action target) | `topOverdueByCustomer()` (shipped): open invoices `daysPastDue>30` grouped by `customerName`, `SUM(grossRate)`, `MAX(days)`; **join `Customer.phone/contactName/email`** | Who do I call today, biggest-and-oldest first? (feeds the AR-reminder cron) |

*Why a stacked bar for aging, not a donut:* a donut destroys the green→red age **ordering** that is the entire signal; the bar preserves it and each segment stays a click target.

---

### ZONE 4 — Profit engine: drivers, lanes, brokers, per-car  *(CORE)*

Who and what produces the money. Three ranked bars + one car-economics strip. Each bar click → entity page.

```
┌─────────────────────────────────┬──────────────────────────────────────┐
│ DRIVER SCORECARD                 │ TOP BROKERS   [ Revenue | Open AR ]   │
│ (rank by ▸ Margin contribution)  │ (top 8 + Other; toggle)               │
│ Mike  ███████████████ $14.2k     │ Velocity Log ████████████ $88k  ⚠31% │
│ José  ████████████ $11.8k        │ RoadRunner   ████████ $52k            │
│ Sam   █████████ $8.9k            │ Apex         ██████ $39k              │
│ Dana  ████ $3.1k                 │ Sunbelt      ████ $24k                │
│  ▸ click → driver page w/ table  │  top bar red if >30% share (concentr.)│
├─────────────────────────────────┼──────────────────────────────────────┤
│ TOP LANES by total margin        │ PER-CAR ECONOMICS                     │
│ Dallas→Phoenix  ██████ $9.4k     │  $/car        cars/load   margin/car  │
│ Atlanta→Miami   █████ $7.1k      │  $612         6.8          $131       │
│ Chicago→Denver  ███ $4.2k        │  ▸ ranked $/car-by-broker bar below   │
│  ▸ click → lane page + table     │   (the rate-quality yardstick)        │
└─────────────────────────────────┴──────────────────────────────────────┘
```

| Tile | Tier | Recharts / component | Binding | Answers |
|---|---|---|---|---|
| **Driver Scorecard** | core | Horizontal ranked `<BarChart>` (toggle revenue ↔ margin-contribution) **+ TanStack table** on the driver page | GROUP by `driverId`: `SUM(grossRate)`, `SUM(vehicleCount)`, `SUM(driverPay)`, `SUM(netProfit)`, realizedMargin% = `netProfit/grossRate`; join `Driver.name/truckNumber/marginPercent` to flag loads under-realizing target cut | Who pulls weight as I add trucks; where's the per-driver pricing leak? |
| **Top Brokers** | core | Horizontal ranked `<BarChart>`, top 8 + "Other", **toggle Revenue↔Open-AR**, top bar red if `>30%` share, bar-drill | GROUP by `customerId` (`@@index[orgId,customerId]`): `SUM(grossRate)`; parallel open-invoice `SUM`; share = max/total + top-3 | Who deserves the next truck — and am I dangerously dependent on one broker? |
| **Top Lanes** | supporting | Horizontal ranked `<BarChart>` by total margin **+ sortable TanStack detail table** | GROUP by normalized `(origin,destination)` text key: `COUNT`, `SUM(grossRate)`, `SUM(netProfit)`, margin/car via `vehicleCount`. **Flag:** light case/whitespace normalization needed (a derived lane key, no schema change). **No RPM** (no miles). | Concentrate booking on high-margin lanes, drop/reprice loss ones |
| **Per-Car Economics** | core | KPI tiles ($/car, cars/load, margin/car) + ranked `<BarChart>` of $/car by broker | `$/car = SUM(grossRate)/SUM(vehicleCount)`; `cars/load = SUM(vehicleCount)/COUNT(loads)`; margin/car likewise. `vehicleCount` is a real Int. **Our honest substitute for impossible RPM.** | Rate quality (the number brokers negotiate) + half-empty trailers bleeding capacity |

---

### ZONE 5 — Fleet & ops pulse  *(CORE — the dispatcher's surface)*

The operational board + utilization. Honest caveat banner: **"Status = scheduled dates entered, NOT GPS/ELD-confirmed."**

```
┌──────────────────────────────────────────────────────────────────────────┐
│ DISPATCHER BOARD            ⚠ status = entered dates, not GPS               │
│ ┌─ PENDING (4) ──┐  ┌─ IN-TRANSIT (6) ─┐  ┌─ UNASSIGNED (2) ─┐            │
│ │ #1042 Dallas   │  │ #1031 ATL→MIA    │  │ #1050 (no driver)│            │
│ │ #1047 🔴past-pu│  │ #1029 🔴past-deliv│  │ #1051 needs▸rev  │            │
│ └────────────────┘  └──────────────────┘  └──────────────────┘            │
├──────────────────────────────────────────────────────────────────────────┤
│ FLEET UTILIZATION — loads/driver this week        [ 2 of 8 trucks idle ]   │
│ Mike  ████████ 8                                                           │
│ José  ██████ 6                                                             │
│ Sam   ███ 3                                                                │
│ Dana  █ 1                                                                  │
│ Rick  (idle) 0  ◀ zero-bar at bottom = the action                         │
│ Lee   (idle) 0                                                             │
└──────────────────────────────────────────────────────────────────────────┘
```

| Tile | Tier | Recharts / component | Binding | Answers |
|---|---|---|---|---|
| **Dispatcher Board** | core | **Kanban columns** by status (HTML/card components, not Recharts) + red exception badges; dense TanStack grouped-table alt | GROUP `Load` by `status`; unassigned = `driverId IS NULL` among Pending/InTransit; past-pickup = `Pending AND pickupDate<now`; past-delivery = `InTransit AND deliveryDate<now`; `needsReview` flag surfaces OCR/money disagreements | The dispatcher's whole job + first action of the day |
| **Fleet Utilization** | core | Horizontal ranked `<BarChart>` loads-per-driver, idle drivers as zero-bars at bottom, + "X of Y idle" KPI | `COUNT loads` + `SUM(vehicleCount)` GROUP by `driverId` by `deliveryDate`-week / active-driver count; idle = `Driver.status='Active'` with 0 delivered loads (LEFT JOIN). **Caveat in UI:** a truck mid-multi-day-haul can read idle in a week — pair with cycle time. | Idle trucks = the most expensive thing I own → assign/add/cut |

---

### ZONE 6 — Strategy & exceptions  *(SUPPORTING — weekly, not daily)*

Slower-cadence reads: pay-velocity, growth-pulse, cycle time, settlement liability. Collapsed/lower by default.

```
┌─────────────────────────────────┬──────────────────────────────────────┐
│ PAY-VELOCITY BY BROKER           │ NEW vs REPEAT BROKER MIX              │
│ (median days-to-pay vs terms)    │ (revenue composition / month)        │
│ Apex       ███ 22d  ✓ ≤Net30     │ ███████░░░  Mar  [new $12k]           │
│ RoadRunner █████ 34d ✗ >Net30    │ ██████░░░░  Apr                       │
│ Velocity   ███████ 51d ✗ slow    │ █████░░░░░  May   ▸ 3 new brokers/mo  │
├─────────────────────────────────┼──────────────────────────────────────┤
│ LOAD CYCLE TIME (pickup→deliv)   │ DRIVER PAY PENDING (unsettled)       │
│ median 2.4d   ▁▃▇▅▂ histogram    │  TOTAL  $31,400   ▸ run settlements  │
│ 0-1d │██                         │  Mike  ████ $9.2k                    │
│ 2-3d │██████                     │  José  ███ $7.1k                     │
│ 4-7d │███                        │  Sam   ██ $4.8k                      │
│ 8+d  │█ ◀ the chase-list         │  ▸ bar click = driver's unsettled lds│
└─────────────────────────────────┴──────────────────────────────────────┘
   Margin % trend (thin sparkline strip)  ▇▆▅▅▄  21.4% ▼ ──────────────────
```

| Tile | Tier | Recharts / component | Binding | Answers |
|---|---|---|---|---|
| **Pay-Velocity by Broker** | core | Horizontal ranked `<BarChart>` median days-to-pay (green ≤ terms, red >), + promised-vs-actual delta column in broker table | per paid load `daysToPay = paidDate − deliveryDate`, GROUP by `customerId` → **median** & avg; compare to parsed `Customer.paymentTerms` ("Net 30"). Median guards against one stale invoice. | Favor fast payers; quick-pay/factor slow ones; creeping days = early default warning |
| **New vs Repeat Mix** | supporting | **Stacked** `<BarChart>` per month (new vs repeat revenue) + "new brokers this month" KPI | per `customerId` `firstLoadDate = MIN(createdAt)`; NEW if in window; split window revenue by flag | The leading growth/sales pulse for 5→50 (repeat alone caps you) |
| **Load Cycle Time** | supporting | KPI (median days) + **histogram** `<BarChart>` (0-1/2-3/4-7/8+ buckets) | per delivered load `days = deliveryDate − pickupDate`; median + p90 + histogram. **Caveat:** entered-date math, NOT ELD actuals — no detention/HOS truth. | Slower trucks = fewer loads/month; the 8+d long-tail is a chase-list |
| **Driver Pay Pending** | supporting | KPI (total) + per-driver ranked `<BarChart>` on settlements view | `pendingDriverPay()` (shipped): `SUM(driverPay) WHERE status='Delivered' AND settledOnSettlementId IS NULL`, GROUP by `driverId` | Cash to reserve before spending AR; large pool → run settlements |
| **Margin % trend** | supporting | thin `<LineChart>` sparkline strip | `SUM(netProfit)/SUM(grossRate)` per period | The rate behind the gross-vs-margin gap; sliding while gross flat = hauling more for less |

---

## 4. Role views (ops-ready)

Same cockpit, same components — a **role flag re-orders zones and sets defaults**. No separate dashboards to maintain; one layout, three lenses.

| | **Owner** (now: all three) | **Dispatcher** (ops) | **Accountant** (AR) |
|---|---|---|---|
| **Lands on / top zone** | Zone 1 Exec KPI + Zone 2 trend (the P&L verdict) | Zone 5 Dispatcher Board (their whole job) | Zone 3 AR command center |
| **Hero tiles** | AR, Unbilled, Revenue, Margin%, Booked Forward | Pending/In-Transit/Unassigned counts, past-date exceptions, cycle time | Outstanding AR, Aging, Overdue-by-broker call list, DSO |
| **Promoted core** | Driver Scorecard, Top Brokers, Per-Car, Fleet Util | Fleet Utilization, Booked Forward, Load Cycle Time | Billing Pipeline, Pay-Velocity, Driver Pay Pending |
| **Demoted / hidden** | nothing (owner sees all) | AR aging, pay-velocity, margin% (read-only or hidden) | Dispatcher board (read-only), driver scorecard margins |
| **Default filter scope** | whole fleet | open/active loads, current week | unpaid invoices, all-time AR |
| **Schema basis** | full read | scoped to ops columns (`status`, dates, `driverId`, `needsReview`) | scoped to `Financials` + `Customer` |

Implementation: a single `role` on the membership drives (a) zone order, (b) which tiles render hero vs collapsed, (c) the default filter. RLS already scopes data by org; role here is a **view preference**, not a new security boundary — the owner can still see everything. Until the team exists, the owner gets the union of all three (the full cockpit above).

---

## 5. Buildable-now vs needs-a-field

**Frame: this is a roadmap, not a wall. ~90% of the cockpit ships today from existing columns. Five fields — ranked by unlock-per-effort — extend it. Owner approves the order.**

### Buildable immediately (existing columns only)

| Cockpit element | Backing columns | Status |
|---|---|---|
| Outstanding AR, Unbilled, Billing Pipeline | `grossRate`, `invoiceStatus`, `status` | shipped (`dashboard-metrics.ts`) |
| AR Aging buckets + drill | `grossRate`, `dueDate`, `invoiceStatus` | shipped (`ar-aging-bar.tsx`) |
| Overdue-by-broker call list | open invoices + `Customer.phone/contactName/email` | shipped, add contact join |
| Revenue & Margin trend | `grossRate`, `netProfit`, `deliveryDate` | shipped (`/api/analytics/revenue`), relabel Net→Margin |
| Margin % trend | `netProfit/grossRate` | now |
| DSO (delivery→paid) | `paidDate`, `deliveryDate`/`createdAt` | now (proxy — honest label) |
| Per-Car Economics ($/car, cars/load, margin/car) | `grossRate`, `netProfit`, `vehicleCount` | now |
| Top Brokers + concentration | `customerId`, `grossRate`, open-AR | now |
| Pay-Velocity by broker | `paidDate`, `deliveryDate`, `Customer.paymentTerms` | now (parse "Net N") |
| Driver Scorecard | `driverId`, `grossRate/driverPay/netProfit/vehicleCount`, `Driver.*` | now |
| Fleet Utilization + idle count | `driverId`, `vehicleCount`, `deliveryDate`, `Driver.status` | now (proxy) |
| Driver Pay Pending | `driverPay`, `status`, `settledOnSettlementId` | shipped (`pendingDriverPay()`) |
| Dispatcher Board | `status`, `driverId`, `pickupDate`, `deliveryDate`, `needsReview` | now |
| Booked Forward | `status`, dates, `grossRate` | now |
| Lane Profitability ($, margin, $/car) | normalized `(origin,destination)`, `vehicleCount` | now (+ derived lane key, no schema change) |
| Load Cycle Time | `deliveryDate − pickupDate` | now (entered-date proxy) |
| New vs Repeat mix | `customerId`, `createdAt`, `grossRate` | now |

### Fields worth adding — ranked by unlock-per-effort

| Rank | Field | Unlocks | Capture cost | Verdict |
|---|---|---|---|---|
| **1** | `Load.promisedDeliveryDate` (DateTime?) | **On-Time Delivery %** — the single most-wanted carrier scorecard KPI and the leading indicator of losing a broker; plus actual-vs-promised cycle time, service-quality cut by driver/lane | One nullable column; **already on every rate-con the OCR reads** (we extract pickup/deliveryDate today) — add to parse prompt + schema. **Cheapest field, highest single-metric unlock.** | **Approve first** |
| **2** | `Financials.invoicedAt` (+ `sentAt`) (DateTime?) | **Billing Lag** (delivery→invoice days) = cheapest cash lever, shrinks DSO 1:1; true invoice-anchored DSO (cleaner than today's proxy); aging-of-unbilled. We own the billing flow, so this is *differentiated*. | One nullable timestamp stamped automatically when `invoiceStatus` flips to Invoiced/Sent — a write in the existing status-transition handler, **zero user input** | **Approve second** |
| **3** | `Load.claimCents` (Int) or small `Claim` table | **Damage/Claims Rate** per car & % of revenue, claims-by-driver/lane — THE car-haul quality+margin metric (driver retraining, risky-lane/vehicle-type calls, insurance scoring) | One nullable Int captured at POD/delivery step (or a Claim table for multi-claim). Moderate — needs a capture point, no external data | Approve when POD flow lands |
| **4** | `Driver.weeklyCarCapacity` (Int?) | Upgrades Fleet Utilization from relative trailing-peak proxy → **true utilization %** (actual/target), making the add-truck/hire trigger precise | One nullable Int + a number input on driver edit. Optional polish (utilization already builds as a proxy) | Nice-to-have |
| **5** | `Load.distanceMiles` (Int?) / geocode city-pairs | **True RPM**, $/loaded-mile, deadhead, lane efficiency — the whole per-mile family the industry benchmarks on, **structurally impossible today** (free-text, ungeocoded) | Highest: manual miles per load (friction) OR geocode+distance lookup at ingest (one-time integration) | Big unlock, not cheap — **$/car is the honest substitute until then** |

---

## 6. What we deliberately DON'T show

Cut to keep the cockpit sharp — each line is one reason.

- **Annualized revenue run-rate** — a vanity headline; for a 5-truck shop with one-big-load weeks it misleads more than it informs.
- **Standalone AR-by-status (4 separate tiles)** — subsumed by the hero Cash Position + the Billing Pipeline funnel; same Pending→Paid flow, less surface.
- **A historical AR-balance sparkline** — the only piece NOT buildable today; needs a per-period AR snapshot we don't store. We won't build snapshot machinery just for a sparkline; the AR tile keeps value+delta only.
- **avg margin-per-load as its own tile** — weak alone; the low-margin signal lives where you act on it (Driver Scorecard, Lane Profitability).
- **HHI / abstract concentration index** — too abstract to action; replaced by the ranked broker bar with a red >30% top bar.
- **Revenue/margin per truck as a distinct trend** — `truckNumber` is a free-text label, not a 1:1 asset register; it's a weaker re-cut of Driver Scorecard.
- **Driver retention/attrition rate** — staleness proxy is noisy at 5-10 trucks where the owner knows every driver; a true rate needs `Driver.startDate` + a real terminated status. Deferred to ~50 trucks; we won't fake a turnover %.
- **Quick-Pay vs Net-30 mix donut** — pay-speed is already in Pay-Velocity; the "cost of quick-pay" headline needs an unstored discount %.
- **Factoring-yield-opportunity worklist** — without a `factoringFeePercent` it collapses into "slowest big payers" = the red end of Pay-Velocity. Defer.
- **On-Time Delivery %, Billing Lag, Damage/Claims Rate** — NOT faked. Each is un-buildable today (no `promisedDeliveryDate` / `invoicedAt` / claim field) and **promoted to §5 fields-worth-adding** rather than fabricated from `dispatchDate` or settlement deductions.
- **True RPM / deadhead / loaded-mile ratio** — structurally impossible (free-text, ungeocoded origins); `$/car` is shown as the honest car-haul substitute.
- **Live truck location / actual transit time / detention** — no ELD/GPS/HOS feed; the Dispatcher Board says "scheduled dates entered, not GPS-confirmed" rather than implying telemetry we don't have.

---

## 7. Recharts leverage note

Today we ship **one** Recharts component — an 8-week revenue line — and nothing else. This spec finally uses the library as a system, with a deliberately small, repeated vocabulary so it stays consistent and fast:

- **`<AreaChart>` (2-series overlay)** — Zone 2 hero trend. The shaded gap between Gross and Margin *is* the driver-pay story; an area does that, a line can't.
- **`<BarChart>` horizontal-stacked** — Zone 3 AR Aging and Billing Pipeline. Stacking preserves the green→red **age order** and stage order a donut would destroy; every segment is a click-drill.
- **`<BarChart>` horizontal-ranked** — the cockpit's workhorse, reused for Driver Scorecard, Top Brokers, Top Lanes, $/car-by-broker, Fleet Utilization, Pay-Velocity, Driver Pay Pending. One component, seven bindings — ranking is how an owner reads "who's biggest / who's the laggard at the bottom."
- **`<BarChart>` histogram** — Load Cycle Time distribution; surfaces the 8+ day long-tail (the chase-list) that a median alone hides.
- **`<BarChart>` stacked-vertical** — New vs Repeat revenue mix per month; composition shift is the growth pulse.
- **`<LineChart>` mini / sparkline** — Zone 1 KPI tiles (Revenue, Margin%, DSO) and the Margin% strip. Trend-in-a-thumbnail; slope is the signal.
- **TanStack Table (not Recharts)** — used precisely where a row is a *multi-attribute action target*, not a magnitude: the Overdue-by-broker call list, the Driver Scorecard detail, the Lane detail. We keep tables and charts in their lanes — charts for *spotting*, tables for *exact figures and actions*.

The discipline: **four Recharts chart types, reused ~15 times**, plus sparklines and tables. That's the difference between a chart library used as decoration and used as a cockpit — every chart binds to a real column (or a §5 field the owner has approved), and every chart is either a verdict or a worklist.

---

*Ready for owner review. No code written. On approval, recommended build order: (1) surround the existing revenue line with Zone 1 KPI row, (2) Zone 3 AR command center (mostly shipped functions, needs the contact join + polish), (3) Zone 4 profit engine, (4) Zone 5 ops, (5) Zone 6 strategy — then field #1 (`promisedDeliveryDate`) to unlock On-Time %.*