"use client";

/**
 * Fleet drivers — Phase D2. The Table tab is GONE: rail + profile IS the section
 * now. The LEFT rail is searchable, Active/All-filterable (avatar + type + status
 * dot) and carries an "Add driver" affordance in its header; the RIGHT
 * DriverProfile card shows/edits the selected driver — including margin (#84
 * parseMarginPercent save-guard), status (#87 retire flow), weekly car capacity,
 * and a destructive delete. The profile now edits EVERY field the old roster
 * table did, so the table code path was deleted wholesale.
 *
 * Data layer: the shared ['drivers'] TanStack query (useDrivers) + the
 * use-drivers mutation hooks (create here, update/delete in the profile). The
 * richer per-driver reads (documents, activity) live in use-driver-profile.ts.
 * Every write surfaces its failure as a toast and invalidates the shared cache.
 */
import React, { useState, useMemo } from "react";
import { useUrlState, stringCodec, nullableStringCodec, enumCodec } from "@/lib/hooks/use-url-state";
import { Plus, Check, MagnifyingGlass, IdentificationCard } from "@/components/kit/icons";
import { DEFAULT_COMPANY_KEEP, defaultCompanyKeep } from "@/lib/driver-margin";
import {
  parseMarginPercent,
  companyCutToDriverPay,
  driverPayToCompanyCut,
} from "@/lib/margin";
import { Card } from "@/components/kit/card";
import { PageHeader } from "@/components/kit/page-header";
import { Input } from "@/components/kit/input";
import { Button } from "@/components/kit/button";
import { AvatarWithInitials } from "@/components/kit/avatar";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/kit/tooltip";
import { Field, FieldControl, FieldLabel } from "@/components/kit/field";
import { useDrivers, type Driver } from "@/lib/hooks/use-loads";
import { useCreateDriver } from "@/lib/hooks/use-drivers";
import { DriverProfile } from "@/components/driver-profile";
import { DriverOnboardingWizard } from "@/components/drivers/driver-onboarding-wizard";
import { FleetSelector } from "@/components/fleet-selector";
import { useMe } from "@/lib/hooks/use-me";
import { canWriteDrivers } from "@/lib/driver-permissions";

/** The add-form's editable state. driverPayPercent + weeklyCarCapacity stay
 *  strings here because they feed <input>s; driverPayPercent is the UI-edge
 *  driver-pay % (owner decision) — parsed via parseMarginPercent (strict
 *  0–100, rejects typos, same rules as the company-cut side) and converted to
 *  company cut via driverPayToCompanyCut before it reaches the API, so a bad
 *  string never fabricates a wrong company cut. "" = unset for both. */
interface NewDriverForm {
  name: string;
  phone: string;
  truckId: string;
  trailerId: string;
  type: string;
  driverPayPercent: string;
  weeklyCarCapacity: string;
}

const EMPTY_NEW_DRIVER: NewDriverForm = {
  name: "",
  phone: "",
  truckId: "",
  trailerId: "",
  type: "Company Driver",
  driverPayPercent: String(
    companyCutToDriverPay(DEFAULT_COMPANY_KEEP["Company Driver"])
  ),
  // P-DASH.0: target cars/week → true Fleet-Utilization %. "" = unset (proxy).
  weeklyCarCapacity: "",
};

const driverTypes = ["Owner Operator", "Company Driver", "Lease Driver"];

function isActiveDriver(d: Driver): boolean {
  // null/legacy status reads as Active (the field was added later; a missing
  // value must not hide a live driver).
  return d.status !== "Inactive";
}

// ---------------------------------------------------------------------------
// Add-driver form — lives in the rail header. Carries the #84 string-margin
// guard: the UI-edge driver-pay % is held as a string and parsed via
// parseMarginPercent (same strict rules); null (empty/typo/out-of-range)
// blocks the write and flags the field. A driver-type change re-defaults the
// field to that type's company-keep %, shown as driver pay. The parsed
// driver-pay value is converted to company cut before the API payload.
// ---------------------------------------------------------------------------

const AddDriverForm: React.FC<{
  onCreated: (id: string) => void;
  onCancel: () => void;
}> = ({ onCreated, onCancel }) => {
  const [newDriver, setNewDriver] = useState<NewDriverForm>(EMPTY_NEW_DRIVER);
  const createDriver = useCreateDriver({
    onSuccess: (driver) => onCreated(driver.id),
  });

  // driverPayPercent is required on create (it defaults to the type's cut,
  // shown as driver pay); an empty/invalid string parses to null and must
  // block the write, never fabricate a number.
  const newDriverPay = parseMarginPercent(newDriver.driverPayPercent);
  const newMargin = newDriverPay === null ? null : driverPayToCompanyCut(newDriverPay);
  const handleAdd = () => {
    if (!newDriver.name || newMargin === null || createDriver.isPending) return;
    createDriver.mutate({
      name: newDriver.name,
      phone: newDriver.phone,
      truckId: newDriver.truckId || null,
      trailerId: newDriver.trailerId || null,
      type: newDriver.type,
      weeklyCarCapacity: newDriver.weeklyCarCapacity,
      // Payload field stays marginPercent = company cut; convert at this edge.
      marginPercent: newMargin,
    });
  };

  return (
    <div className="space-y-3 rounded-lg border border-border p-3">
      <Field>
        <FieldLabel>Name</FieldLabel>
        <FieldControl>
          <Input
            className="h-9"
            placeholder="Name"
            value={newDriver.name}
            onChange={(e) => setNewDriver({ ...newDriver, name: e.target.value })}
          />
        </FieldControl>
      </Field>
      <Field>
        <FieldLabel>Type</FieldLabel>
        <Select
          value={newDriver.type}
          onValueChange={(value) =>
            setNewDriver({
              ...newDriver,
              type: value,
              driverPayPercent: String(
                companyCutToDriverPay(defaultCompanyKeep(value))
              ),
            })
          }
        >
          <FieldControl>
            <SelectTrigger className="w-full h-9" aria-label="Driver type">
              <SelectValue />
            </SelectTrigger>
          </FieldControl>
          <SelectContent>
            {driverTypes.map((t) => (
              <SelectItem key={t} value={t}>
                {t}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <FleetSelector
        kind="truck"
        label="Assigned truck"
        selectedId={newDriver.truckId || null}
        selectedUnitNumber={null}
        onAssign={(truckId) => setNewDriver({ ...newDriver, truckId })}
      />
      <FleetSelector
        kind="trailer"
        label="Assigned trailer"
        selectedId={newDriver.trailerId || null}
        selectedUnitNumber={null}
        onAssign={(trailerId) => setNewDriver({ ...newDriver, trailerId })}
      />
      {/* Margin + capacity do NOT use FieldControl: it would clone the Input
          and override aria-invalid with the Field's error state, clobbering the
          #84 parse-driven flag. The <label> wraps the Input (implicit
          association) and sets aria-invalid directly (as the table did). */}
      <label
        htmlFor="new-driver-pay-percent"
        className="grid gap-1.5 text-sm font-medium text-foreground"
      >
        Driver pay %
        <Tooltip>
          <TooltipTrigger asChild>
            <Input
              id="new-driver-pay-percent"
              className="h-9"
              placeholder="Driver pay %"
              type="number"
              aria-label="Driver pay percent"
              aria-invalid={newMargin === null || undefined}
              value={newDriver.driverPayPercent}
              onChange={(e) =>
                setNewDriver({ ...newDriver, driverPayPercent: e.target.value })
              }
            />
          </TooltipTrigger>
          <TooltipContent>% the driver keeps; company gets the rest</TooltipContent>
        </Tooltip>
      </label>
      <label
        htmlFor="new-driver-weekly-capacity"
        className="grid gap-1.5 text-sm font-medium text-foreground"
      >
        Cars/wk
        <Tooltip>
          <TooltipTrigger asChild>
            <Input
              id="new-driver-weekly-capacity"
              className="h-9"
              placeholder="Cars/wk"
              type="number"
              min={0}
              aria-label="Weekly car capacity"
              value={newDriver.weeklyCarCapacity}
              onChange={(e) =>
                setNewDriver({ ...newDriver, weeklyCarCapacity: e.target.value })
              }
            />
          </TooltipTrigger>
          <TooltipContent>Target cars hauled per week (for utilization %)</TooltipContent>
        </Tooltip>
      </label>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          size="sm"
          onClick={handleAdd}
          disabled={createDriver.isPending || newMargin === null || !newDriver.name}
          aria-label="Create driver"
        >
          <Check weight="bold" /> Add
        </Button>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Rail — searchable / status-filterable driver list + Add-driver affordance.
// ---------------------------------------------------------------------------

const DriversRail: React.FC<{
  drivers: Driver[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onCreated: (id: string) => void;
  canCreate: boolean;
}> = ({ drivers, selectedId, onSelect, onCreated, canCreate }) => {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"active" | "all">("active");
  const [isAdding, setIsAdding] = useState(false);
  const [onboarding, setOnboarding] = useState(false);

  // Deep-linkable rail state: ?q= search and ?status=all mirror into the URL so
  // a filtered driver list is shareable + survives refresh. "active" is the
  // default so it stays OUT of the URL (clean URLs). replaceState (default) —
  // keystroke filters must not pollute Back.
  useUrlState("q", search, setSearch, stringCodec);
  useUrlState("status", statusFilter === "active" ? null : statusFilter, setStatusFilter, enumCodec(["active", "all"]));

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return drivers.filter((d) => {
      if (statusFilter === "active" && !isActiveDriver(d)) return false;
      if (!q) return true;
      return (
        d.name.toLowerCase().includes(q) ||
        (d.type ?? "").toLowerCase().includes(q) ||
        (d.truck?.unitNumber ?? "").toLowerCase().includes(q)
      );
    });
  }, [drivers, search, statusFilter]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-foreground">Drivers</span>
        {canCreate ? (
          <div className="flex gap-1.5">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setOnboarding(true)}
              aria-label="Onboard driver"
              title="Guided setup: roster, trip pay, deductions, DQ file"
            >
              <IdentificationCard /> Onboard
            </Button>
            <Button
              size="sm"
              onClick={() => setIsAdding((v) => !v)}
              aria-label="Add driver"
              aria-expanded={isAdding}
            >
              <Plus weight="bold" /> Add driver
            </Button>
          </div>
        ) : (
          <span className="text-xs font-medium text-muted-foreground">
            Read-only
          </span>
        )}
      </div>

      {canCreate && onboarding ? (
        <DriverOnboardingWizard
          open
          onClose={() => setOnboarding(false)}
          onFinished={(id) => {
            setOnboarding(false);
            onCreated(id);
          }}
        />
      ) : null}

      {canCreate && isAdding && (
        <AddDriverForm
          onCreated={(id) => {
            setIsAdding(false);
            onCreated(id);
          }}
          onCancel={() => setIsAdding(false)}
        />
      )}

      <div className="relative">
        <MagnifyingGlass className="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
        <Input
          className="pl-8"
          placeholder="Search drivers…"
          aria-label="Search drivers"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      <Select
        value={statusFilter}
        onValueChange={(v) => setStatusFilter(v as "active" | "all")}
      >
        <SelectTrigger size="sm" className="w-full" aria-label="Filter drivers by status">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="active">Active only</SelectItem>
          <SelectItem value="all">All drivers</SelectItem>
        </SelectContent>
      </Select>

      <ul className="space-y-1" aria-label="Driver list">
        {filtered.length === 0 ? (
          <li className="text-sm text-muted-foreground px-2 py-4">
            No drivers match.
          </li>
        ) : (
          filtered.map((d) => {
            const active = isActiveDriver(d);
            const selected = d.id === selectedId;
            return (
              <li key={d.id}>
                <button
                  type="button"
                  onClick={() => onSelect(d.id)}
                  aria-current={selected ? "true" : undefined}
                  className={`flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors ${
                    selected ? "bg-muted" : "hover:bg-muted/60"
                  }`}
                >
                  <div className="relative">
                    <AvatarWithInitials name={d.name} className="size-9" />
                    <span
                      aria-hidden
                      className={`absolute -bottom-0.5 -right-0.5 size-3 rounded-full border-2 border-background ${
                        active ? "bg-success-fill" : "bg-muted-foreground"
                      }`}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div
                      className={`text-sm font-medium truncate ${
                        active ? "text-foreground" : "text-muted-foreground"
                      }`}
                    >
                      {d.name}
                    </div>
                    <div className="text-xs text-muted-foreground truncate">
                      {d.type ?? "Driver"}
                    </div>
                  </div>
                </button>
              </li>
            );
          })
        )}
      </ul>
    </div>
  );
};

// ---------------------------------------------------------------------------

export const DriversSection: React.FC = () => {
  const { data: drivers = [] } = useDrivers();
  const { data: me } = useMe();
  const canCreate = canWriteDrivers(me?.role);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  useUrlState("driver", selectedId, setSelectedId, nullableStringCodec, {
    mode: "push",
    defaultValue: null,
  });
  // Default the selection to the first active driver once the list loads, so the
  // detail pane isn't empty on arrival. Derived (not an effect) to satisfy the
  // no-setState-in-effect rule: read the effective selection from state OR fall
  // back to the first driver for display; only persist on user click.
  const selectedExists = selectedId && drivers.some((driver) => driver.id === selectedId);
  const effectiveId = selectedExists
    ? selectedId
    : (drivers.find(isActiveDriver) ?? drivers[0])?.id ?? null;

  return (
    <TooltipProvider>
      <div className="space-y-6">
        <PageHeader
          title="Fleet Drivers"
          description="Profiles, contact, equipment, compliance, margin & status — all in one place"
        />

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[280px_1fr]">
          <Card className="p-3">
            <DriversRail
              drivers={drivers}
              selectedId={effectiveId}
              onSelect={setSelectedId}
              onCreated={setSelectedId}
              canCreate={canCreate}
            />
          </Card>
          <DriverProfile
            driverId={effectiveId}
            onDeleted={() => setSelectedId(null)}
          />
        </div>
      </div>
    </TooltipProvider>
  );
};
