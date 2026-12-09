"use client";

/**
 * Phase D2 — the driver profile's READ-ONLY details grid (Contact / Employment /
 * Equipment / Notes), split out of driver-profile.tsx to keep that file under
 * the repo's ~600 LOC ceiling once the margin/status/delete edit controls
 * (retired from the Table tab) folded in.
 *
 * Presentation-only: it takes the already-loaded DriverProfile row plus the
 * pre-computed license-expiry warning flags (daysUntilDue is owned by the
 * caller so it agrees with the documents block). No fetching, no money.
 */
import React from "react";
import {
  Phone,
  EnvelopeSimple,
  MapPin,
  Truck,
  Calendar,
  IdentificationCard,
  Warning,
  Package,
  Car,
  FileText,
  Rows,
} from "@/components/kit/icons";
import { EmailQuickAction } from "@/components/email/email-quick-action";
import { formatDateUTC } from "@/lib/date-utils";
import { DRIVER_DOCUMENTS_ANCHOR_ID } from "@/lib/compliance-ui";
import type { DriverProfile as DriverProfileData } from "@/lib/hooks/use-driver-profile";

/** A labelled row in a block: icon + label + value (value falls back to "—"). */
function InfoRow({
  icon,
  label,
  children,
}: {
  icon: React.ReactNode;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-2.5">
      <span className="mt-0.5 text-muted-foreground [&_svg]:size-4">{icon}</span>
      <div className="min-w-0">
        <div className="text-xs font-medium text-muted-foreground">{label}</div>
        <div className="text-sm text-foreground">{children}</div>
      </div>
    </div>
  );
}

export const ProfileDetails: React.FC<{
  driver: DriverProfileData;
  /** The CDL compliance document's current expiresOn (F-2: no longer
   *  driver.licenseExpiration -- the client stopped selecting it in release
   *  1 (PR #435); the column was dropped in release 2, migration 20260829160000).
   *  Null renders "—". */
  cdlExpiresOn: string | null;
  licenseDays: number | null;
  licenseWarn: boolean;
}> = ({ driver, cdlExpiresOn, licenseDays, licenseWarn }) => (
  <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
    {/* Contact block */}
    <div className="space-y-3">
      <h3 className="text-sm font-semibold text-foreground">Contact</h3>
      <InfoRow icon={<Phone />} label="Phone">
        {driver.phone ? (
          <a href={`tel:${driver.phone}`} className="text-primary hover:underline">
            {driver.phone}
          </a>
        ) : (
          "—"
        )}
      </InfoRow>
      <InfoRow icon={<EnvelopeSimple />} label="Email">
        {driver.email ? (
          <EmailQuickAction
            email={driver.email}
            subject={driver.name ? `Driver ${driver.name}` : undefined}
            className="text-primary hover:underline break-all"
          >
            {driver.email}
          </EmailQuickAction>
        ) : (
          "—"
        )}
      </InfoRow>
      <InfoRow icon={<MapPin />} label="Address">
        {driver.address || "—"}
      </InfoRow>
    </div>

    {/* Employment block */}
    <div className="space-y-3">
      <h3 className="text-sm font-semibold text-foreground">Employment</h3>
      <InfoRow icon={<Calendar />} label="Hire date">
        {formatDateUTC(driver.hireDate)}
      </InfoRow>
      <InfoRow icon={<IdentificationCard />} label="License #">
        {driver.licenseNumber || "—"}
      </InfoRow>
      <InfoRow
        icon={
          licenseWarn ? (
            <Warning weight="fill" className="text-warning" />
          ) : (
            <Calendar />
          )
        }
        label="License expiration"
      >
        {cdlExpiresOn ? (
          <span
            className={
              licenseDays !== null && licenseDays < 0
                ? "text-danger font-medium"
                : licenseWarn
                  ? "text-warning font-medium"
                  : undefined
            }
          >
            {formatDateUTC(cdlExpiresOn)}
            {licenseDays !== null && licenseDays < 0
              ? " (expired)"
              : licenseWarn
                ? ` (in ${licenseDays}d)`
                : ""}
          </span>
        ) : (
          // D7/L4-F7: the old Edit-form DatePicker is gone (F-2 — the CDL date
          // lives on the compliance document spine now); point the operator
          // at the anchor rather than leaving a bare "—" with no next step.
          <a href={`#${DRIVER_DOCUMENTS_ANCHOR_ID}`} className="text-primary hover:underline">
            Record CDL
          </a>
        )}
      </InfoRow>
    </div>

    {/* Equipment block */}
    <div className="space-y-3">
      <h3 className="text-sm font-semibold text-foreground">Equipment</h3>
      <InfoRow icon={<Truck />} label="Truck">
        {driver.truck?.unitNumber ?? "—"}
      </InfoRow>
      <InfoRow icon={<Package />} label="Trailer">
        {driver.trailer?.unitNumber ?? "—"}
      </InfoRow>
      <InfoRow icon={<FileText />} label="Trailer type">
        {driver.trailer?.trailerType ?? driver.trailerType ?? "—"}
      </InfoRow>
      <InfoRow icon={<Car />} label="Operable-only">
        {driver.operableOnly ? "Operable vehicles only" : "Any condition"}
      </InfoRow>
      <InfoRow icon={<Rows />} label="Units">
        {driver.trailer?.nominalVehicleCapacity ?? driver.unitCount ?? "—"}
      </InfoRow>
    </div>

    {/* Notes */}
    <div className="space-y-3">
      <h3 className="text-sm font-semibold text-foreground">Notes</h3>
      <p className="text-sm text-foreground whitespace-pre-wrap">
        {driver.notes || <span className="text-muted-foreground">—</span>}
      </p>
    </div>
  </div>
);
