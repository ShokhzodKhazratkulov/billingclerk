"use client";

import { Button } from "@/components/kit/button";
import { CaretDown } from "@/components/kit/icons";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/kit/dropdown-menu";

/**
 * Section nav chips for the load drawer (owner report: "one long scroll, six
 * sections" — hard to jump around). One entry per section that's ALWAYS
 * rendered (not the conditional Delay/Split blocks, which can return null and
 * would make a chip a silent no-op) — read straight off each section's own
 * on-screen title so the chip labels never drift from what's actually on
 * screen. Split out of load-drawer.tsx to stay under the LOC ceiling.
 */

export const LOAD_DRAWER_SECTIONS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "load-drawer-route", label: "Route" },
  { id: "load-drawer-schedule", label: "Schedule" },
  { id: "load-drawer-equipment", label: "Equipment" },
  { id: "load-drawer-vehicles", label: "Vehicles" },
  { id: "load-drawer-billing", label: "Billing" },
  { id: "load-drawer-notes", label: "Notes" },
  { id: "load-drawer-customer-updates", label: "Updates" },
  { id: "load-drawer-documents", label: "Documents" },
  { id: "load-drawer-inspections", label: "Inspections" },
  { id: "load-drawer-claims", label: "Claims" },
  { id: "load-drawer-accidents", label: "Accidents" },
  { id: "load-drawer-checkins", label: "Check-ins" },
  { id: "load-drawer-history", label: "History" },
];

const GROUPS = [
  { label: "Overview", ids: ["load-drawer-overview"] },
  { label: "Vehicles", ids: ["load-drawer-vehicles", "load-drawer-inspections", "load-drawer-claims", "load-drawer-accidents"] },
  { label: "Route", ids: ["load-drawer-route", "load-drawer-schedule", "load-drawer-equipment", "load-drawer-checkins"] },
  { label: "Billing", ids: ["load-drawer-billing"] },
  { label: "Documents & activity", ids: ["load-drawer-documents", "load-drawer-notes", "load-drawer-customer-updates", "load-drawer-history"] },
];

function jumpTo(id: string) {
  document.getElementById(id)?.scrollIntoView({
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    block: "start",
  });
}

export function LoadDrawerSectionNav() {
  return (
    <nav aria-label="Jump to section" className="flex gap-1 overflow-x-auto border-b bg-background px-5 py-2">
      {GROUPS.map((group) => group.ids.length === 1 ? (
        <Button key={group.label} variant="ghost" size="sm" className="shrink-0" onClick={() => jumpTo(group.ids[0])}>{group.label}</Button>
      ) : (
        <DropdownMenu key={group.label}>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="sm" className="shrink-0">{group.label}<CaretDown aria-hidden /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {group.ids.map((id) => <DropdownMenuItem key={id} onSelect={() => jumpTo(id)}>{LOAD_DRAWER_SECTIONS.find((section) => section.id === id)?.label}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
      ))}
    </nav>
  );
}
