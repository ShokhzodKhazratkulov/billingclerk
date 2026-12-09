/**
 * The app's primary page set — the single source of truth for both the AppShell
 * sidebar (src/components/kit/app-shell) and the command palette's Pages group
 * (src/components/command-palette.tsx). Lives in lib/ (not app-shell) so the
 * palette can import it without a circular dependency — app-shell already
 * imports the palette to mount it, so the palette importing app-shell back
 * would evaluate NAV as undefined at module-load time.
 *
 * Data only: href + label + icon + operational group. Settings is
 * intentionally NOT here — the sidebar renders it separately at the bottom,
 * and the palette appends it.
 */
import {
  SquaresFour,
  Truck,
  Receipt,
  Buildings,
  Users,
  CurrencyDollar,
  ChartBar,
  ChatCircleDots,
  Queue,
  ShieldCheck,
  EnvelopeSimple,
  Tray,
  Route,
  ClipboardText,
  Warning,
  Scales,
  FileMagnifyingGlass,
  Garage,
  Flask,
} from "@/components/kit/icons";
import type { Icon } from "@/components/kit/icons";

export const NAV_GROUPS = ["Main", "Operations", "Finance", "Fleet", "Safety", "System", "Account"] as const;
export type NavGroup = (typeof NAV_GROUPS)[number];
export type NavItem = { href: string; label: string; icon: Icon; group: NavGroup };

// Operational spine — top-level, daily use. Settings sits apart, at the bottom.
export const NAV: NavItem[] = [
  { href: "/", label: "Dashboard", icon: SquaresFour, group: "Main" },
  // Driver<->dispatch messages — same word as the mobile Inbox tab (owner
  // ruling 2026-09-10).
  { href: "/inbox", label: "Inbox", icon: ChatCircleDots, group: "Main" },
  // R11 REMOVED the `/agents` entry. The surface is deleted and the URL is a
  // permanent 308 to `/decisions` (owner ruling D10) — kept in `next.config.ts` as a
  // BOOKMARK CATCH, not as a second way in. A sidebar link to a redirect is how
  // a "decommissioned" surface stays in a user's muscle memory for a year.
  //
  // The badge is now real: `use-nav-badges.ts` reads the list envelope's
  // server-computed `totalCount`, never an array length.
  //
  // 2026-09-10 owner ruling: this surface moves from `/inbox` to `/decisions`
  // so `/inbox` is free for driver↔dispatch messages (a sibling slice). The
  // component directory (`src/components/inbox/`) and every `Inbox*`
  // technical identifier are unchanged — only this route and its label move.
  { href: "/decisions", label: "Decisions", icon: Tray, group: "Main" },
  // R12 — the reconciliation evidence exception surface (unmatched/held PaymentEvidence
  // + zero-yield collected emails). A sibling of Decisions, not a replacement: Decisions
  // is the decision queue (cards to approve/dismiss), this is the audit/backlog
  // view (what the pipeline collected vs. what a human has ever seen).
  { href: "/decisions/evidence", label: "Evidence", icon: FileMagnifyingGlass, group: "Main" },
  { href: "/dispatch", label: "Dispatch", icon: Truck, group: "Operations" },
  { href: "/trips", label: "Trips", icon: Route, group: "Operations" },
  { href: "/emails", label: "Emails", icon: EnvelopeSimple, group: "Operations" },
  { href: "/customers", label: "Contact Book", icon: Buildings, group: "Operations" },
  { href: "/billing", label: "Billing / AR", icon: CurrencyDollar, group: "Finance" },
  { href: "/settlements", label: "Settlements", icon: Receipt, group: "Finance" },
  { href: "/reports", label: "Reports", icon: ChartBar, group: "Finance" },
  { href: "/drivers", label: "Drivers", icon: Users, group: "Fleet" },
  // FLT-9 (Wave D): the equipment workspace — every truck and trailer, its
  // documents, DVIRs and maintenance. Sits between Drivers and Compliance so
  // the two subject lists bracket the spine that hangs off both.
  { href: "/fleet", label: "Fleet", icon: Garage, group: "Fleet" },
  { href: "/compliance", label: "Compliance", icon: ShieldCheck, group: "Safety" },
  // Claims: Scales icon distinguishes dispute/liability claims from regulatory compliance.
  { href: "/claims", label: "Claims", icon: Scales, group: "Safety" },
  { href: "/safety/roadside", label: "Roadside", icon: ClipboardText, group: "Safety" }, // wave-b/tree2
  { href: "/safety/accidents", label: "Accidents", icon: Warning, group: "Safety" }, // wave-b/tree3
  { href: "/safety/drug-alcohol", label: "Drug & alcohol", icon: Flask, group: "Safety" }, // wave-d/saf-7
  { href: "/safety/insurance", label: "Insurance", icon: ShieldCheck, group: "Safety" }, // wave-d/saf-3
  { href: "/jobs", label: "Processing activity", icon: Queue, group: "System" },
];
