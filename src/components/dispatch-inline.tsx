"use client";

/**
 * Inline dispatch actions (P-DISPATCH.1): assign a driver / change a status from
 * the row itself, no dossier, no modal. Both are the CHIP look you see in the row,
 * now sitting on the kit's Popover + Command wrappers (one combobox
 * implementation and real listbox/option ARIA) instead of a legacy command panel.
 * The two highest-frequency dispatcher actions still happen in one click without
 * opening the detail panel.
 */
import * as React from "react";
import { cn } from "@/lib/utils";
import { Check, CaretDown, Plus } from "@/components/kit/icons";
import { LOAD_STATUSES } from "@/lib/validation";
import { isActiveDriver } from "@/lib/driver-status";
import { applyStatusChange } from "@/lib/cancel-load";
import { useConfirm } from "@/components/kit/confirm";
import { DriverAvatar } from "@/components/driver-avatar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/kit/popover";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/kit/command";

interface DriverLite {
  id: string;
  name: string;
  type?: string | null;
  status?: string | null;
}

// These pickers are triggered from inside the LoadDrawer panel (z-[101]); the
// content must clear it — z-[60] left them occluded and unclickable (caught by
// the drawer-reassign e2e). Applied to both PopoverContents below.

/**
 * Driver cell: shows the assigned driver as a chip, or a glaring amber "Assign"
 * affordance when unassigned (the single biggest fix — the empty-driver state must
 * be visible + actionable in the row). Click → type-ahead driver list → assign.
 * `capacity` (optional) is a derived Σ-vehicleCount hint per driver, shown to help
 * load-balancing; computed by the caller from the loads it already holds.
 */
export function DriverAssign({
  driverId,
  driverName,
  drivers,
  onAssign,
  capacityById,
}: {
  driverId: string | null;
  driverName: string | null;
  drivers: DriverLite[];
  onAssign: (driverId: string) => void; // "" clears the assignment
  capacityById?: Record<string, number>;
}) {
  const [open, setOpen] = React.useState(false);
  // Exclude retired (Inactive) drivers — they can't be assigned to NEW work.
  // (null/legacy status reads as Active, so only "Inactive" is dropped.)
  const activeDrivers = React.useMemo(
    () => drivers.filter((d) => isActiveDriver(d)),
    [drivers]
  );
  const assigned = !!driverId;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={(e) => e.stopPropagation()} // don't toggle the row's expand
          className={cn(
            "inline-flex items-center gap-1.5 rounded-md px-2.5 h-8 text-xs font-medium border transition-colors max-w-[160px]",
            assigned
              ? "bg-muted/50 text-foreground border-border hover:bg-muted"
              : "bg-warning-bg text-warning border-transparent hover:brightness-95"
          )}
        >
          {driverId ? (
            <>
              <DriverAvatar driverId={driverId} name={driverName ?? "Driver"} size="sm" className="shrink-0" />
              <span className="truncate">{driverName ?? "Driver"}</span>
            </>
          ) : (
            <>
              <Plus className="w-3.5 h-3.5 shrink-0" weight="bold" />
              <span>Assign</span>
            </>
          )}
          <CaretDown className="size-4 shrink-0" weight="bold" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        aria-label="Find a driver"
        align="start"
        sideOffset={4}
        onClick={(e) => e.stopPropagation()}
        className="w-64 p-0"
      >
        <Command
          label="Find a driver"
          // The "· <type>" suffix is baked into the option text so both the
          // display and the command filter see it — but search by name is what the
          // dispatcher types, so also key each row on its bare name/type.
          filter={(value, search, keywords) => {
            const hay = `${value} ${keywords?.join(" ") ?? ""}`.toLowerCase();
            return hay.includes(search.trim().toLowerCase()) ? 1 : 0;
          }}
        >
          <CommandInput placeholder="Find a driver…" />
          <CommandList className="max-h-64">
            <CommandEmpty>No drivers match.</CommandEmpty>
            {assigned && (
              <CommandItem
                value="__clear__"
                keywords={["clear", "unassign"]}
                onSelect={() => {
                  onAssign("");
                  setOpen(false);
                }}
                className="text-destructive data-[selected=true]:text-destructive"
              >
                <span className="w-4 shrink-0" />
                <span className="flex-1 min-w-0">Clear assignment</span>
              </CommandItem>
            )}
            {activeDrivers.map((d) => {
              const selected = d.id === driverId;
              return (
                <CommandItem
                  key={d.id}
                  value={d.id}
                  keywords={[d.name, d.type ?? ""]}
                  onSelect={() => {
                    onAssign(d.id);
                    setOpen(false);
                  }}
                >
                  <span className="w-4 shrink-0">
                    {selected && <Check className="w-4 h-4" weight="bold" />}
                  </span>
                  <span className="flex items-center justify-between gap-2 w-full min-w-0">
                    {/* "· <type>" suffix is the e2e OPTION disambiguator — keep it. */}
                    <span className="truncate">
                      {d.name}
                      {d.type ? (
                        <span className="text-muted-foreground"> · {d.type}</span>
                      ) : null}
                    </span>
                    {capacityById?.[d.id] != null && (
                      <span className="text-2xs text-muted-foreground tabular-nums shrink-0">
                        {capacityById[d.id]} cars
                      </span>
                    )}
                  </span>
                </CommandItem>
              );
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Status cell: the semantic badge is a button → popover with ALL FOUR transitions
 * (fixes the old dossier control that omitted "Pending" and lived behind an
 * expand). Current status is checked + disabled.
 */
export function StatusChange({
  status,
  loadNumber,
  onChange,
  children,
}: {
  status: string;
  loadNumber: string;
  onChange: (status: string) => void;
  children: React.ReactNode; // the badge trigger
}) {
  const [open, setOpen] = React.useState(false);
  const confirm = useConfirm();
  const selectStatus = async (next: string) => {
    setOpen(false);
    await applyStatusChange(next, loadNumber, confirm, onChange);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={(e) => e.stopPropagation()}
          className="cursor-pointer"
        >
          {children}
        </button>
      </PopoverTrigger>
      <PopoverContent
        aria-label={`Change status for load ${loadNumber}`}
        align="start"
        sideOffset={4}
        onClick={(e) => e.stopPropagation()}
        className="w-44 p-0"
      >
        <Command>
          <CommandList className="max-h-64">
            {LOAD_STATUSES.map((st) => {
              const selected = st === status;
              return (
                <CommandItem
                  key={st}
                  value={st}
                  keywords={[labelFor(st)]}
                  disabled={selected}
                  onSelect={() => void selectStatus(st)}
                >
                  <span className="w-4 shrink-0">
                    {selected && <Check className="w-4 h-4" weight="bold" />}
                  </span>
                  <span className="flex-1 min-w-0">{labelFor(st)}</span>
                </CommandItem>
              );
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** Pretty label for a canonical status (InTransit → "In Transit"). */
function labelFor(st: string): string {
  return st === "InTransit" ? "In Transit" : st;
}
