"use client";

import type { ReactNode } from "react";
import { Badge } from "@/components/kit/badge";
import { Card } from "@/components/kit/card";
import { Checkbox } from "@/components/kit/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import { Switch } from "@/components/kit/switch";
import { Route, WarningCircle } from "@/components/kit/icons";
import { useTripSettings, useUpdateTripSettings } from "@/lib/hooks/use-trip-settings";
import {
  TRIP_CAPACITY_OVERRIDE_ROLES,
  TRIP_DRIVER_PAY_AVAILABLE,
  type TripCapacityOverrideRole,
} from "@/lib/trips/settings-contract";
import { TripPayPoliciesCard } from "./trip-pay-policies-card";

const ROLE_LABELS: Record<TripCapacityOverrideRole, string> = {
  owner: "Owner",
  admin: "Administrator",
  dispatcher: "Dispatcher",
};

function SettingRow({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 py-4 first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p className="mt-0.5 max-w-2xl text-xs leading-5 text-muted-foreground">{description}</p>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

export function TripOperationsSection() {
  const settingsQuery = useTripSettings();
  const update = useUpdateTripSettings();
  const settings = settingsQuery.data;
  const disabled = settingsQuery.isLoading || update.isPending || !settings;

  const toggleRole = (role: TripCapacityOverrideRole, checked: boolean) => {
    if (!settings) return;
    const next = checked
      ? [...settings.capacityOverrideRoles, role]
      : settings.capacityOverrideRoles.filter((candidate) => candidate !== role);
    update.mutate({ capacityOverrideRoles: next });
  };

  return (
    <Card className="gap-6 p-6 sm:p-8">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-2.5">
          <Route className="size-5 shrink-0 text-muted-foreground" weight="duotone" />
          <div>
            <h3 className="text-sm font-bold text-foreground">Trip Operations</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Control the multi-load driver-day workspace and its release rules.
            </p>
          </div>
        </div>
        <Badge variant={settings?.tripsEnabled ? "success" : "outline"}>
          {settings?.tripsEnabled ? "Pilot active" : "Off"}
        </Badge>
      </div>

      {settingsQuery.isError && (
        <div className="flex gap-2 rounded-md border border-danger/30 bg-danger-bg px-3 py-2 text-xs text-danger">
          <WarningCircle className="mt-0.5 size-4 shrink-0" />
          Trip settings could not be loaded. No permissive defaults were applied.
        </div>
      )}
      {(settings?.invalidKeys.length ?? 0) > 0 && (
        <div className="flex gap-2 rounded-md border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning">
          <WarningCircle className="mt-0.5 size-4 shrink-0" />
          Invalid stored settings are using restrictive defaults: {settings?.invalidKeys.join(", ")}.
        </div>
      )}

      <div className="divide-y divide-border">
        <SettingRow
          title="Enable Trip planning"
          description="Allows dispatchers to build and change Trips. Turning this off keeps history readable and still permits governed cancellation."
        >
          <Switch
            aria-label="Enable Trip planning"
            checked={settings?.tripsEnabled ?? false}
            disabled={disabled}
            onCheckedChange={(tripsEnabled) => update.mutate({ tripsEnabled })}
          />
        </SettingRow>
        <SettingRow
          title="Allow new fleet assets"
          description="Lets authorized users add trucks and trailers inline. Existing assignments remain readable when off."
        >
          <Switch
            aria-label="Allow new fleet assets"
            checked={settings?.fleetAssetsEnabled ?? false}
            disabled={disabled}
            onCheckedChange={(fleetAssetsEnabled) => update.mutate({ fleetAssetsEnabled })}
          />
        </SettingRow>
        <SettingRow
          title="Default operations workspace"
          description="Sets the first operational destination for general dashboard and navigation actions."
        >
          <Select
            value={settings?.defaultOperationsView ?? "dispatch"}
            disabled={disabled || !settings?.tripsEnabled}
            onValueChange={(defaultOperationsView) => update.mutate({
              defaultOperationsView: defaultOperationsView as "dispatch" | "trips",
            })}
          >
            <SelectTrigger className="w-44" aria-label="Default operations workspace">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="dispatch">Dispatch</SelectItem>
              <SelectItem value="trips">Trips</SelectItem>
            </SelectContent>
          </Select>
        </SettingRow>
        <SettingRow
          title="Require a PTI before release"
          description="Blocks Trip release when no pre-trip inspection is recorded; open out-of-service defects always block."
        >
          <Switch
            aria-label="Require a PTI before release"
            checked={settings?.requirePtiForRelease ?? false}
            disabled={disabled}
            onCheckedChange={(requirePtiForRelease) => update.mutate({ requirePtiForRelease })}
          />
        </SettingRow>
        <SettingRow
          title="Capacity override roles"
          description="Only selected roles may record a reason and release a Trip above the trailer's entered vehicle capacity."
        >
          <div className="flex flex-wrap justify-end gap-3">
            {TRIP_CAPACITY_OVERRIDE_ROLES.map((role) => (
              <Checkbox
                key={role}
                checked={settings?.capacityOverrideRoles.includes(role) ?? false}
                disabled={disabled}
                onCheckedChange={(checked) => toggleRole(role, checked === true)}
              >
                {ROLE_LABELS[role]}
              </Checkbox>
            ))}
          </div>
        </SettingRow>
        <SettingRow
          title="Trip-based driver pay"
          description="Includes confirmed Trip compensation in driver settlements. Keep this off until your team is ready to pay drivers by Trip."
        >
          <Switch
            aria-label="Trip-based driver pay"
            checked={settings?.driverPayEnabled ?? false}
            disabled={disabled || !TRIP_DRIVER_PAY_AVAILABLE}
            onCheckedChange={(driverPayEnabled) => update.mutate({ driverPayEnabled })}
          />
        </SettingRow>
      </div>

      {/* The switch above turns Trip pay ON; without a policy the server still
          refuses every Trip's pay with trip_compensation_policy_not_found. The
          policy surface is what makes the switch mean something, so it lives
          directly under it and only appears once the org has opted in. */}
      {settings?.driverPayEnabled ? <TripPayPoliciesCard /> : null}
    </Card>
  );
}
