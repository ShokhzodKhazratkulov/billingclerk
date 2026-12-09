"use client";

import { useState } from "react";
import { PageHeader } from "@/components/kit/page-header";
import { ComplianceKpiStrip } from "@/components/kpi/register-kpi-strips";
import { Button } from "@/components/kit/button";
import { Checkbox } from "@/components/kit/checkbox";
import { EmptyState } from "@/components/empty-state";
import { IdentificationCard } from "@/components/kit/icons";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/kit/tabs";
import { ExpiringDocumentsTable, type OnOpenComplianceSubject } from "./expiring-documents-table";
import { DocumentSlotsTable } from "./document-slots-table";
import { InspectionsTable } from "./inspections-table";
import { MaintenanceDueTable } from "@/components/maintenance/maintenance-due-table";
import { InsuranceAttentionTable } from "@/components/safety/insurance-attention-table";
import { INSPECTION_STATUSES, type InspectionStatus } from "@/lib/inspection-shared";
import { enumCodec, useUrlState, type UrlCodec } from "@/lib/hooks/use-url-state";
import { useDrivers } from "@/lib/hooks/use-loads";
import { useFleet } from "@/lib/hooks/use-fleet";
import type { ComplianceSubject } from "@/lib/hooks/use-compliance-docs";

const WINDOW_OPTIONS = ["30", "60", "90"] as const;
type WindowDays = (typeof WINDOW_OPTIONS)[number];
type StatusFilter = InspectionStatus | "all";
// D5/L4-F5: Drivers tab added — the audit-activity-feed's "Open Compliance"
// link for a Driver's DQ event now lands somewhere reachable.
// Units (§0.9/D-3, FLT-1 v1): ONE tab, one kind+unit picker. The /fleet
// workspace (FLT-9) now renders the same DocumentSlotsTable on each unit's
// page; this tab stays as the fleet-wide picker for the compliance journey.
const COMPLIANCE_TABS = ["expiring", "drivers", "units", "company"] as const;
type ComplianceTab = (typeof COMPLIANCE_TABS)[number];

/** The Units picker's Select value, ONE discriminated-union state so
 *  DocumentSlotsTable's subject prop can never point at both a truck and a
 *  trailer at once (spec §4.4 rule 2 — two separate selectedTruckId /
 *  selectedTrailerId states would let both be set). */
type UnitSubject = Extract<ComplianceSubject, { type: "Truck" | "Trailer" }>;

function encodeUnitValue(subject: UnitSubject): string {
  return `${subject.type}:${subject.id}`;
}

function decodeUnitValue(value: string): UnitSubject | null {
  const [type, id] = value.split(":");
  if ((type === "Truck" || type === "Trailer") && id) return { type, id };
  return null;
}

const booleanCodec: UrlCodec<boolean> = {
  encode: (value) => (value ? "1" : null),
  decode: (value) => (value === "1" ? true : null),
};

export function ComplianceSection() {
  const [tab, setTab] = useState<ComplianceTab>("expiring");
  const [windowDays, setWindowDays] = useState<WindowDays>("30");
  const [includeInactive, setIncludeInactive] = useState(false);
  const [status, setStatus] = useState<StatusFilter>("all");
  const [selectedDriverId, setSelectedDriverId] = useState<string | null>(null);
  const [selectedUnit, setSelectedUnit] = useState<UnitSubject | null>(null);
  const { data: drivers = [] } = useDrivers();
  const { data: fleet } = useFleet();
  const trucks = fleet?.trucks ?? [];
  const trailers = fleet?.trailers ?? [];

  useUrlState("tab", tab === "expiring" ? null : tab, setTab, enumCodec(COMPLIANCE_TABS));
  useUrlState(
    "days",
    windowDays === "30" ? null : windowDays,
    setWindowDays,
    enumCodec(WINDOW_OPTIONS)
  );
  useUrlState("inactive", includeInactive ? true : null, setIncludeInactive, booleanCodec);
  useUrlState(
    "inspectionStatus",
    status === "all" ? null : status,
    setStatus,
    enumCodec(INSPECTION_STATUSES)
  );

  // D6/L4-F6: an ExpiringDocumentsTable subject click switches THIS page's
  // tab (and, for a driver or unit, pre-selects them) rather than a
  // same-route <Link> the URL hydrate effect can't observe.
  const openSubject: OnOpenComplianceSubject = (openTab, id) => {
    setTab(openTab);
    if (openTab === "drivers" && id) setSelectedDriverId(id);
    if (openTab === "units" && id) {
      const unit = decodeUnitValue(id);
      if (unit) setSelectedUnit(unit);
    }
  };

  return (
    <div className="space-y-8">
      <PageHeader
        title="Compliance"
        description="Fleet document expirations and pickup/delivery inspections in one audit-ready view."
      />
      <ComplianceKpiStrip />

      <Tabs value={tab} onValueChange={(v) => setTab(v as ComplianceTab)}>
        <TabsList variant="pill">
          <TabsTrigger value="expiring">Expiring</TabsTrigger>
          <TabsTrigger value="drivers">Drivers</TabsTrigger>
          <TabsTrigger value="units">Units</TabsTrigger>
          <TabsTrigger value="company">Company</TabsTrigger>
        </TabsList>
        <TabsContent value="expiring" className="space-y-4 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex items-center rounded-md border bg-muted/40 p-0.5">
              {WINDOW_OPTIONS.map((days) => (
                <Button
                  key={days}
                  variant="ghost"
                  size="sm"
                  aria-pressed={windowDays === days}
                  className={windowDays === days ? "bg-background shadow-xs hover:bg-background" : ""}
                  onClick={() => setWindowDays(days)}
                >
                  {days} days
                </Button>
              ))}
            </div>
            <Checkbox
              id="include-inactive"
              checked={includeInactive}
              onCheckedChange={(checked) => setIncludeInactive(checked === true)}
              className="text-sm text-muted-foreground"
            >
              Include inactive drivers
            </Checkbox>
          </div>
          <ExpiringDocumentsTable
            days={Number(windowDays)}
            includeInactive={includeInactive}
            onOpenSubject={openSubject}
          />
          {/* FLT-4′ (REF §8 BORROW 2): preventive maintenance that is overdue or
              due soon, beside the documents — the same fact the /fleet strip
              counts and each unit's Maintenance tab shows, from ONE derivation. */}
          <h3 className="pt-2 text-sm font-semibold">Maintenance due</h3>
          <MaintenanceDueTable />
          {/* SAF-3: policies expired or inside the InsuranceCertificate lead days,
              from the same derivation the /safety/insurance strip counts. */}
          <h3 className="pt-2 text-sm font-semibold">Insurance</h3>
          <InsuranceAttentionTable />
        </TabsContent>
        <TabsContent value="drivers" className="space-y-4 pt-4">
          <Select value={selectedDriverId ?? ""} onValueChange={(v) => setSelectedDriverId(v || null)}>
            <SelectTrigger className="w-full sm:w-[280px]" aria-label="Driver">
              <SelectValue placeholder="Select a driver" />
            </SelectTrigger>
            <SelectContent>
              {drivers.map((driver) => (
                <SelectItem key={driver.id} value={driver.id}>
                  {driver.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {selectedDriverId ? (
            <DocumentSlotsTable subject={{ type: "Driver", id: selectedDriverId }} />
          ) : (
            <EmptyState
              icon={IdentificationCard}
              title="Select a driver"
              description="Choose a driver above to see their DQ file."
            />
          )}
        </TabsContent>
        <TabsContent value="units" className="space-y-4 pt-4">
          {trucks.length + trailers.length === 0 ? (
            // C5/L4-F6: an honest one-line empty state instead of a picker
            // rendering two group labels over nothing.
            <p className="text-sm text-muted-foreground">
              No trucks or trailers yet — add one from the dispatch fleet selector.
            </p>
          ) : (
            <>
          <Select
            value={selectedUnit ? encodeUnitValue(selectedUnit) : ""}
            onValueChange={(v) => setSelectedUnit(decodeUnitValue(v))}
          >
            <SelectTrigger className="w-full sm:w-[280px]" aria-label="Unit">
              <SelectValue placeholder="Select a unit" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectLabel>Trucks</SelectLabel>
                {trucks.map((truck) => (
                  // C-63: the option label is the unit number, never a cuid.
                  <SelectItem key={truck.id} value={encodeUnitValue({ type: "Truck", id: truck.id })}>
                    {truck.unitNumber}
                  </SelectItem>
                ))}
              </SelectGroup>
              <SelectGroup>
                <SelectLabel>Trailers</SelectLabel>
                {trailers.map((trailer) => (
                  <SelectItem key={trailer.id} value={encodeUnitValue({ type: "Trailer", id: trailer.id })}>
                    {trailer.unitNumber}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {selectedUnit ? (
            <DocumentSlotsTable subject={selectedUnit} />
          ) : (
            <EmptyState
              icon={IdentificationCard}
              title="Select a unit"
              description="Choose a truck or trailer above to see its document file."
            />
          )}
            </>
          )}
        </TabsContent>
        <TabsContent value="company" className="pt-4">
          <DocumentSlotsTable subject={{ type: "Org" }} />
        </TabsContent>
      </Tabs>

      <div className="space-y-4">
        <div className="flex justify-end">
          <Select value={status} onValueChange={(value) => setStatus(value as StatusFilter)}>
            <SelectTrigger size="sm" className="w-[190px]" aria-label="Filter inspections by status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All non-voided</SelectItem>
              {INSPECTION_STATUSES.map((value) => (
                <SelectItem key={value} value={value}>
                  {value === "PickupSigned" ? "Pickup signed" : value}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <InspectionsTable
          filters={{
            status: status === "all" ? undefined : status,
            includeVoided: status === "Voided",
            take: 100,
          }}
        />
      </div>
    </div>
  );
}
