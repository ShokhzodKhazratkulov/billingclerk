"use client";

/**
 * Phase D — the driver profile card (ship.cars profile pattern). Renders the
 * full dossier for the driver selected in the rail: identity header, contact,
 * employment (with a license-expiration warning tint), equipment capabilities,
 * notes, an inline EDIT mode, the documents block, and a per-day activity feed.
 *
 * Money boundary (AGENTS.md): NO money renders here. marginPercent is the
 * company's cut % (0–100) — NOT money. STORAGE and the API payload field stay
 * company-cut; the UI edge (owner decision) presents the DRIVER-PAY %
 * instead, converted via companyCutToDriverPay/driverPayToCompanyCut
 * (margin.ts) — a plain `100 − x` reflection, so the driver-facing "Keeps N%"
 * chip and the edit input show the SAME number. Edit mode carries the #84
 * guard ported EXACTLY from the retired roster table: the driver-pay value is
 * held as STRING state, parsed via parseMarginPercent (strict 0–100, rejects
 * typos — the same rules apply to the pay side, since it's still a 0–100
 * percent), Save is disabled + the field is aria-invalid when parse === null,
 * and a driver-type change re-defaults it via defaultCompanyKeep converted to
 * driver pay. The parsed driver-pay value is converted BACK to company cut
 * before it reaches the PUT payload — settle() and every other consumer keep
 * receiving company cut unchanged.
 *
 * Dates: display via date-utils formatDateUTC; the license-expiry warning uses
 * daysUntilDue (the app's day-math authority) so it agrees with the documents
 * block and any future dashboard warning built from the same value. Edit-mode
 * date fields use the DatePicker, which speaks "YYYY-MM-DD".
 */
import React, { useState } from "react";
import {
  PencilSimple,
  DotsThreeVertical,
  Trash,
} from "@/components/kit/icons";
import { daysUntilDue } from "@/lib/date-utils";
import { defaultCompanyKeep } from "@/lib/driver-margin";
import {
  parseMarginPercent,
  companyCutToDriverPay,
  driverPayToCompanyCut,
} from "@/lib/margin";
import { useConfirm } from "@/components/kit/confirm";
import { Card } from "@/components/kit/card";
import { Button } from "@/components/kit/button";
import { Checkbox } from "@/components/kit/checkbox";
import { Input } from "@/components/kit/input";
import { Textarea } from "@/components/kit/textarea";
import { Badge } from "@/components/kit/badge";
import { Field, FieldControl, FieldLabel } from "@/components/kit/field";
import { DatePicker } from "@/components/kit/date-picker";
import { AvatarWithInitials } from "@/components/kit/avatar";
import { QueryError } from "@/components/kit/query-state";
import { Skeleton } from "@/components/kit/skeleton";
import { ActivityFeed } from "@/components/driver-activity-feed";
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
  TooltipTrigger,
} from "@/components/kit/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/kit/dropdown-menu";
import { useUpdateDriver, useDeleteDriver } from "@/lib/hooks/use-drivers";
import {
  useDriverProfile,
  type DriverProfile as DriverProfileData,
} from "@/lib/hooks/use-driver-profile";
import { useComplianceDocs } from "@/lib/hooks/use-compliance-docs";
import { useComplianceSettings } from "@/lib/hooks/use-compliance-settings";
import { resolveLeadDays } from "@/lib/compliance/settings-contract";
import { DriverDocuments } from "@/components/driver-documents";
import { DriverEscrowCard } from "@/components/driver-escrow-card";
import { DriverTelegramSection } from "@/components/driver-telegram";
import { ProfileDetails } from "@/components/driver-profile-details";
import { DRIVER_DOCUMENTS_ANCHOR_ID } from "@/lib/compliance-ui";
import { FleetSelector } from "@/components/fleet-selector";
import { useMe } from "@/lib/hooks/use-me";
import {
  canDeleteDrivers,
  canWriteDrivers,
} from "@/lib/driver-permissions";

const DRIVER_TYPES = ["Owner Operator", "Company Driver", "Lease Driver"];

function isActive(status: DriverProfileData["status"]): boolean {
  // null/legacy reads as Active (the field was added later).
  return status !== "Inactive";
}

/** The editable subset of the profile — now the FULL driver (the Table tab that
 *  used to own margin/status was retired). driverPayPercent + weeklyCarCapacity
 *  are held as STRINGS (they feed <input>s): driverPayPercent is the UI-edge
 *  driver-pay % (owner decision), parsed via parseMarginPercent (#84 guard,
 *  same strict 0–100 rules) and converted to company cut via
 *  driverPayToCompanyCut before it reaches the API, so a typo can never
 *  fabricate a wrong company cut. Date fields hold DatePicker "YYYY-MM-DD". */
interface ProfileForm {
  name: string;
  type: string;
  status: "Active" | "Inactive";
  driverPayPercent: string;
  weeklyCarCapacity: string;
  phone: string;
  email: string;
  address: string;
  hireDate: string;
  licenseNumber: string;
  truckId: string;
  trailerId: string;
  operableOnly: boolean;
  notes: string;
}

function formFrom(d: DriverProfileData): ProfileForm {
  return {
    name: d.name,
    type: d.type ?? "Company Driver",
    status: isActive(d.status) ? "Active" : "Inactive",
    driverPayPercent: String(companyCutToDriverPay(d.marginPercent)),
    weeklyCarCapacity: d.weeklyCarCapacity != null ? String(d.weeklyCarCapacity) : "",
    phone: d.phone ?? "",
    email: d.email ?? "",
    address: d.address ?? "",
    hireDate: d.hireDate ? d.hireDate.slice(0, 10) : "",
    licenseNumber: d.licenseNumber ?? "",
    truckId: d.truckId ?? "",
    trailerId: d.trailerId ?? "",
    operableOnly: d.operableOnly,
    notes: d.notes ?? "",
  };
}

/** The selected driver's full dossier: identity header (with Edit + a
 *  destructive delete kebab), the edit form (name/type/status/margin/capacity/
 *  contact/employment/equipment/notes), read-only details, documents, and the
 *  activity feed. Keyed by driverId upstream so a selection change resets edit
 *  state without a setState-in-effect. */
const DriverProfileInner: React.FC<{
  driverId: string;
  onDeleted?: () => void;
}> = ({ driverId, onDeleted }) => {
  const { data: driver, isLoading, error, refetch } = useDriverProfile(driverId);
  const { data: complianceDocs } = useComplianceDocs({ type: "Driver", id: driverId });
  // C1/C2/L4-F1/L2-F2: the CDL chip must agree with the Documents tab's own
  // DQ pill and the Expiring tab/nav badge, all resolved through the SAME
  // org-settings map — never a flat constant (the two-authority C-31 shape).
  const { data: complianceSettings } = useComplianceSettings();
  const { data: me } = useMe();
  const canEdit = canWriteDrivers(me?.role);
  const canDelete = canDeleteDrivers(me?.role);
  const confirm = useConfirm();
  const [isEditing, setIsEditing] = useState(false);
  const [form, setForm] = useState<ProfileForm | null>(null);

  const updateDriver = useUpdateDriver({
    onSuccess: () => {
      setIsEditing(false);
      setForm(null);
    },
  });
  // On success clear the selection so the rail refreshes and the pane resets.
  // A 409-with-history is surfaced by the hook's default error toast, which
  // carries the server's message naming the retire alternative.
  const deleteDriver = useDeleteDriver({
    onSuccess: () => onDeleted?.(),
  });

  if (isLoading) {
    return (
      <Card className="space-y-4 p-6">
        <div className="flex items-center gap-3">
          <Skeleton className="size-12 rounded-full" />
          <div className="space-y-2">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-4 w-24" />
          </div>
        </div>
        <Skeleton className="h-24 w-full" />
      </Card>
    );
  }
  if (error) {
    return <QueryError message={error.message} onRetry={() => void refetch()} />;
  }
  if (!driver) return null;

  const active = isActive(driver.status);
  // Display-only contract share: what the DRIVER keeps, via the same UI-edge
  // conversion the edit form uses (margin.ts), so the chip and the input agree.
  const driverKeeps = companyCutToDriverPay(driver.marginPercent);
  const cdlExpiresOn = complianceDocs?.find((d) => d.category === "CDL" && !d.archivedAt)?.currentVersion?.expiresOn ?? null;
  const licenseDays = daysUntilDue(cdlExpiresOn);
  // Resolved lead days, not the flat EXPIRING_SOON_DAYS constant (C1/L4-F1):
  // undefined while settings are still loading leaves the chip unwarned
  // rather than guessing, matching the skeleton-until-loaded rule C2 uses
  // elsewhere.
  const cdlLeadDays = complianceSettings ? resolveLeadDays(complianceSettings, "Driver", "CDL") : null;
  const licenseWarn = licenseDays !== null && cdlLeadDays !== null && licenseDays <= cdlLeadDays;

  const beginEdit = () => {
    if (!canEdit) return;
    setForm(formFrom(driver));
    setIsEditing(true);
  };

  // #84 guard: parse the string driver-pay % strictly (same rules as company
  // cut — it's still a 0–100 percent). null (empty/typo/out-of-range) flags
  // the field aria-invalid AND disables Save so a bad value can never reach
  // the settlement math. Only meaningful while editing (form set).
  const driverPayParsed = form ? parseMarginPercent(form.driverPayPercent) : null;
  const marginParsed = driverPayParsed === null ? null : driverPayToCompanyCut(driverPayParsed);
  const showEditor = canEdit && isEditing && form !== null;

  const handleSave = () => {
    if (!canEdit || !form || marginParsed === null || updateDriver.isPending) return;
    updateDriver.mutate({
      id: driver.id,
      name: form.name,
      type: form.type,
      status: form.status,
      // Payload field stays marginPercent = company cut; convert at this edge.
      marginPercent: marginParsed,
      weeklyCarCapacity:
        form.weeklyCarCapacity === "" ? null : form.weeklyCarCapacity,
      phone: form.phone || null,
      email: form.email || null,
      address: form.address || null,
      hireDate: form.hireDate || null,
      licenseNumber: form.licenseNumber || null,
      ...(form.truckId !== (driver.truckId ?? "")
        ? { truckId: form.truckId || null }
        : {}),
      ...(form.trailerId !== (driver.trailerId ?? "")
        ? { trailerId: form.trailerId || null }
        : {}),
      operableOnly: form.operableOnly,
      notes: form.notes || null,
    });
  };

  const handleDelete = async () => {
    if (!canDelete) return;
    if (
      !(await confirm({
        title: "Delete driver?",
        body: "Only drivers with no load or settlement history can be deleted. To retire an active driver, set them Inactive instead.",
        confirmLabel: "Delete driver",
      }))
    )
      return;
    // The route 409s on history (FK RESTRICT); the hook toasts that message.
    deleteDriver.mutate(driver.id);
  };

  return (
    <div className="space-y-4" data-testid="driver-profile">
      <Card className="p-6 space-y-6">
        {/* Identity header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <AvatarWithInitials name={driver.name} className="size-12 text-base" />
            <div className="min-w-0">
              <h2 className="text-lg font-semibold text-foreground truncate">
                {driver.name}
              </h2>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-muted-foreground uppercase tracking-tight">
                  {driver.type ?? "Driver"}
                </span>
                <Badge variant={active ? "success" : "neutral"}>
                  {active ? "Active" : "Inactive"}
                </Badge>
                <Badge variant="info" aria-label={`Driver keeps ${driverKeeps} percent`}>
                  Keeps {driverKeeps}%
                </Badge>
              </div>
            </div>
          </div>
          {!showEditor && (canEdit || canDelete) && (
            <div className="flex items-center gap-1">
              {canEdit && (
                <Button variant="secondary" size="sm" onClick={beginEdit}>
                  <PencilSimple weight="light" /> Edit
                </Button>
              )}
              {canDelete && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Driver actions"
                    >
                      <DotsThreeVertical weight="bold" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      variant="destructive"
                      aria-label="Delete driver"
                      onSelect={() => void handleDelete()}
                    >
                      <Trash weight="light" /> Delete driver
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          )}
          {!showEditor && !canEdit && !canDelete && (
            <Badge variant="neutral">Read-only</Badge>
          )}
        </div>

        {showEditor && form ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field>
                <FieldLabel>Name</FieldLabel>
                <FieldControl>
                  <Input
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                  />
                </FieldControl>
              </Field>
              <Field>
                <FieldLabel>Type</FieldLabel>
                <Select
                  value={form.type}
                  onValueChange={(v) =>
                    // Driver-type change re-defaults the margin to that type's
                    // company-keep % — ported EXACTLY from the retired table —
                    // shown as driver pay at the UI edge.
                    setForm({
                      ...form,
                      type: v,
                      driverPayPercent: String(
                        companyCutToDriverPay(defaultCompanyKeep(v))
                      ),
                    })
                  }
                >
                  <FieldControl>
                    <SelectTrigger className="w-full" aria-label="Driver type">
                      <SelectValue />
                    </SelectTrigger>
                  </FieldControl>
                  <SelectContent>
                    {DRIVER_TYPES.map((t) => (
                      <SelectItem key={t} value={t}>
                        {t}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel>Status</FieldLabel>
                <Select
                  value={form.status}
                  onValueChange={(v) =>
                    setForm({ ...form, status: v as "Active" | "Inactive" })
                  }
                >
                  <FieldControl>
                    <SelectTrigger className="w-full" aria-label="Driver status">
                      <SelectValue />
                    </SelectTrigger>
                  </FieldControl>
                  <SelectContent>
                    <SelectItem value="Active">Active</SelectItem>
                    <SelectItem value="Inactive">Inactive</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              {/* Margin + capacity deliberately do NOT use FieldControl: it
                  clones the child and OVERRIDES aria-invalid with the Field's
                  error state, which would clobber the #84 parse-driven flag.
                  The <label> wraps the Input (implicit association) and sets
                  aria-invalid directly, so a typo stays visibly flagged. */}
              <label
                htmlFor={`driver-${driver.id}-pay-percent`}
                className="grid gap-1.5 text-sm font-medium text-foreground"
              >
                Driver pay %
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Input
                      id={`driver-${driver.id}-pay-percent`}
                      type="number"
                      aria-label="Driver pay percent"
                      aria-invalid={marginParsed === null || undefined}
                      value={form.driverPayPercent}
                      onChange={(e) =>
                        setForm({ ...form, driverPayPercent: e.target.value })
                      }
                    />
                  </TooltipTrigger>
                  <TooltipContent>% the driver keeps; company gets the rest</TooltipContent>
                </Tooltip>
              </label>
              <label
                htmlFor={`driver-${driver.id}-weekly-capacity`}
                className="grid gap-1.5 text-sm font-medium text-foreground"
              >
                Cars/wk
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Input
                      id={`driver-${driver.id}-weekly-capacity`}
                      type="number"
                      min={0}
                      aria-label="Weekly car capacity"
                      value={form.weeklyCarCapacity}
                      onChange={(e) =>
                        setForm({ ...form, weeklyCarCapacity: e.target.value })
                      }
                    />
                  </TooltipTrigger>
                  <TooltipContent>Target cars hauled per week (for utilization %)</TooltipContent>
                </Tooltip>
              </label>
              <Field>
                <FieldLabel>Phone</FieldLabel>
                <FieldControl>
                  <Input
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  />
                </FieldControl>
              </Field>
              <Field>
                <FieldLabel>Email</FieldLabel>
                <FieldControl>
                  <Input
                    type="email"
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                  />
                </FieldControl>
              </Field>
              <Field>
                <FieldLabel>Address</FieldLabel>
                <FieldControl>
                  <Input
                    value={form.address}
                    onChange={(e) =>
                      setForm({ ...form, address: e.target.value })
                    }
                  />
                </FieldControl>
              </Field>
              <Field>
                <FieldLabel>Hire date</FieldLabel>
                <DatePicker
                  value={form.hireDate || undefined}
                  onChange={(v) => setForm({ ...form, hireDate: v ?? "" })}
                  ariaLabel="Hire date"
                  placeholder="No hire date"
                />
              </Field>
              <Field>
                <FieldLabel>License #</FieldLabel>
                <FieldControl>
                  <Input
                    value={form.licenseNumber}
                    onChange={(e) =>
                      setForm({ ...form, licenseNumber: e.target.value })
                    }
                  />
                </FieldControl>
              </Field>
              <FleetSelector
                kind="truck"
                label="Assigned truck"
                selectedId={form.truckId || null}
                selectedUnitNumber={driver.truck?.unitNumber ?? null}
                onAssign={(truckId) => setForm({ ...form, truckId })}
              />
              <FleetSelector
                kind="trailer"
                label="Assigned trailer"
                selectedId={form.trailerId || null}
                selectedUnitNumber={driver.trailer?.unitNumber ?? null}
                onAssign={(trailerId) => setForm({ ...form, trailerId })}
              />
            </div>
            <Checkbox
              checked={form.operableOnly}
              onCheckedChange={(checked) =>
                setForm({ ...form, operableOnly: checked === true })
              }
              className="text-sm text-foreground"
            >
              Handles ONLY operable vehicles
            </Checkbox>
            <Field>
              <FieldLabel>Notes</FieldLabel>
              <FieldControl>
                <Textarea
                  rows={3}
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                />
              </FieldControl>
            </Field>
            <div className="flex justify-end gap-2">
              <Button
                variant="secondary"
                onClick={() => {
                  setIsEditing(false);
                  setForm(null);
                }}
              >
                Cancel
              </Button>
              <Button
                onClick={handleSave}
                disabled={
                  updateDriver.isPending ||
                  !form.name.trim() ||
                  marginParsed === null
                }
              >
                Save profile
              </Button>
            </div>
          </div>
        ) : (
          <ProfileDetails
            driver={driver}
            cdlExpiresOn={cdlExpiresOn}
            licenseDays={licenseDays}
            licenseWarn={licenseWarn}
          />
        )}
      </Card>

      {/* Telegram connection (Driver TMA, S5) */}
      <Card className="p-6">
        <DriverTelegramSection driverId={driver.id} driverName={driver.name} />
      </Card>

      {/* Documents */}
      <Card id={DRIVER_DOCUMENTS_ANCHOR_ID} className="scroll-mt-6 p-6">
        <DriverDocuments driverId={driver.id} />
      </Card>

      {/* Escrow + fuel chargeback default (Wave D ACC-8 / ACC-9′) */}
      <Card className="p-6">
        <DriverEscrowCard driverId={driver.id} fuelChargebackDefault={driver.fuelChargebackDefault ?? false} />
      </Card>

      {/* Activity feed */}
      <Card className="p-6 space-y-3">
        <h3 className="text-sm font-semibold text-foreground">Activity</h3>
        <ActivityFeed driverId={driver.id} />
      </Card>
    </div>
  );
};

/**
 * Public entry. Renders the empty state when nothing is selected; otherwise
 * mounts the inner card KEYED by driverId so a selection change gives it fresh
 * edit state (no setState-in-effect needed to reset the form).
 */
export const DriverProfile: React.FC<{
  driverId: string | null;
  onDeleted?: () => void;
}> = ({ driverId, onDeleted }) => {
  if (!driverId) {
    return (
      <Card className="flex h-full min-h-64 items-center justify-center p-8">
        <p className="text-sm text-muted-foreground">
          Select a driver from the list to view their profile.
        </p>
      </Card>
    );
  }
  return (
    <DriverProfileInner key={driverId} driverId={driverId} onDeleted={onDeleted} />
  );
};
