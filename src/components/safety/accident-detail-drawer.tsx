"use client";

import * as React from "react";
import Link from "next/link";
import { Drawer } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { useConfirm } from "@/components/kit/confirm";
import { DownloadSimple, UploadSimple } from "@/components/kit/icons";
import { Input } from "@/components/kit/input";
import { QueryError } from "@/components/kit/query-state";
import { toast } from "@/components/kit/toast";
import {
  canAdjudicateAccidents,
  canSeedClaims,
  canWriteAccidents,
} from "@/lib/accidents/permissions";
import {
  dotRecordableDisplay,
  driverConditionDisplay,
  locationDisplay,
  occurredDisplay,
  preventabilityDisplay,
  type AccidentRow,
} from "@/lib/accidents/register-view";
import {
  postAccidentTestEligibility,
  postAccidentTestRequiredByRule,
} from "@/lib/accidents/rules";
import {
  SEED_SKIP_REASONS,
  type SeedSkipReason,
} from "@/lib/accidents/vocabulary";
import { formatDateUTC } from "@/lib/date-utils";
import {
  useAccident,
  useArchiveAccident,
  useAttachPoliceReport,
  useSeedCargoClaims,
  type AccidentResponse,
  type SeedCargoClaimsResponse,
} from "@/lib/hooks/use-accidents";
import { accidentKey } from "@/lib/hooks/accident-keys";
import { useClaims } from "@/lib/hooks/use-claims";
import { complianceVersionDownloadUrl } from "@/lib/hooks/use-compliance-docs";
import { useMe } from "@/lib/hooks/use-me";
import { AccidentForm } from "./accident-form";

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right">{children}</span>
    </div>
  );
}

function subjectLinks(accident: AccidentRow): Array<string | React.ReactElement> {
  const links: Array<string | React.ReactElement | null> = [
    accident.driverNameSnapshot
      ? accident.driverId
        ? <Link key="driver" className="hover:underline" href={`/drivers?driver=${encodeURIComponent(accident.driverId)}`}>{accident.driverNameSnapshot}</Link>
        : accident.driverNameSnapshot
      : null,
    accident.truckUnitNumber ? `Truck ${accident.truckUnitNumber}` : null,
    accident.trailerUnitNumber ? `Trailer ${accident.trailerUnitNumber}` : null,
    accident.tripId && accident.tripNumber
      ? <Link key="trip" className="hover:underline" href={`/trips/${encodeURIComponent(accident.tripId)}`}>Trip {accident.tripNumber}</Link>
      : null,
    accident.loadId
      ? <Link key="load" className="hover:underline" href={`/dispatch?load=${encodeURIComponent(accident.loadId)}`}>Load {accident.loadNumber ?? "Unnumbered"}</Link>
      : null,
  ];
  return links.filter(
    (value): value is string | React.ReactElement => value !== null
  );
}

function SeedResults({
  result,
  cargo,
}: {
  result: SeedCargoClaimsResponse;
  cargo: AccidentRow["cargoVinSnapshot"];
}) {
  const vehicleLabel = (vehicleId: string) => {
    const vehicle = cargo?.find((row) => row.vehicleId === vehicleId);
    return vehicle?.vin ?? vehicle?.label ?? (vehicle ? `Vehicle ${vehicle.position}` : "cargo vehicle");
  };
  return (
    <div className="space-y-2 rounded-md border border-border p-3 text-sm" data-testid="accident-seed-results">
      {result.created.map((row) => <p key={row.claimId}>Created <Link className="font-medium hover:underline" href={`/claims/${encodeURIComponent(row.claimId)}`}>{row.claimNumber}</Link> · {row.linkedDamageIds.length} damage mark{row.linkedDamageIds.length === 1 ? "" : "s"}</p>)}
      {result.existing.map((row) => <p key={row.claimId}>Already linked <Link className="font-medium hover:underline" href={`/claims/${encodeURIComponent(row.claimId)}`}>{row.claimNumber}</Link></p>)}
      {result.skipped.map((row) => (
        <p key={`${row.vehicleId}:${row.inspectionId ?? "none"}`} className="text-muted-foreground">
          Skipped {vehicleLabel(row.vehicleId)}: <span className="font-mono text-xs">{row.reason}</span>
          {row.reason === "claim-exists" ? (
            <> — {row.claimId ? <Link className="font-medium hover:underline" href={`/claims/${encodeURIComponent(row.claimId)}`}>open the existing claim</Link> : "open the existing claim"} and attach it to this accident.</>
          ) : null}
        </p>
      ))}
    </div>
  );
}

function seedSkipsFromError(
  error: Error | null
): SeedCargoClaimsResponse["skipped"] {
  if (!error || !("detail" in error)) return [];
  const detail = (error as { detail?: unknown }).detail;
  if (!detail || typeof detail !== "object" || !("skipped" in detail)) return [];
  const skipped = (detail as { skipped?: unknown }).skipped;
  if (!Array.isArray(skipped)) return [];
  return skipped.flatMap((value) => {
    if (!value || typeof value !== "object") return [];
    const row = value as Record<string, unknown>;
    if (
      typeof row.vehicleId !== "string" ||
      typeof row.reason !== "string" ||
      !(SEED_SKIP_REASONS as readonly string[]).includes(row.reason)
    ) {
      return [];
    }
    return [{
      vehicleId: row.vehicleId,
      inspectionId: typeof row.inspectionId === "string" ? row.inspectionId : null,
      reason: row.reason as SeedSkipReason,
      ...(typeof row.claimId === "string" ? { claimId: row.claimId } : {}),
    }];
  });
}

function DetailBody({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const query = useAccident(id);
  const { data: me } = useMe();
  const claims = useClaims({ accidentId: id });
  const confirm = useConfirm();
  const [fileSelection, setFileSelection] = React.useState<{
    file: File;
    expectedVersion: number;
  } | null>(null);
  const [pickerVersion, setPickerVersion] = React.useState<number | null>(null);
  const [seedResult, setSeedResult] = React.useState<SeedCargoClaimsResponse | null>(null);
  const [editInteractionLocked, setEditInteractionLocked] = React.useState(false);
  const archive = useArchiveAccident(id, {
    onSuccess: ({ accident }, input) => {
      queryClient.setQueryData<AccidentResponse>(accidentKey(id), { accident });
      toast.success(input.archived ? `${accident.accidentNumber} archived` : `${accident.accidentNumber} restored`);
    },
  });
  const seed = useSeedCargoClaims(id, {
    onSuccess: (result) => {
      // The seed response carries the new CAS version but not the full row.
      // Advance the open detail synchronously so a follow-up edit cannot race
      // the invalidation refetch with the now-stale pre-seed version.
      queryClient.setQueryData<AccidentResponse>(accidentKey(id), (current) =>
        current
          ? { accident: { ...current.accident, version: result.accident.version } }
          : current
      );
      setSeedResult(result);
      toast.success(result.created.length ? `${result.created.length} claim${result.created.length === 1 ? "" : "s"} created` : "No new claims were needed");
    },
  });
  const upload = useAttachPoliceReport(id, {
    onSuccess: ({ accident }) => {
      queryClient.setQueryData<AccidentResponse>(accidentKey(id), { accident });
      toast.success("Police report attached");
      setFileSelection(null);
      setPickerVersion(null);
    },
  });

  if (query.isLoading) return <p className="text-sm text-muted-foreground">Loading accident…</p>;
  if (query.error || !query.data) {
    return <QueryError message={query.error?.message ?? "Accident not found"} onRetry={() => void query.refetch()} />;
  }
  const accident = query.data.accident;
  const canWrite = canWriteAccidents(me?.role) && !accident.archivedAt;
  const canAdjudicate = canAdjudicateAccidents(me?.role);
  const canSeed = canSeedClaims(me?.role) && !accident.archivedAt;
  const ruleRequiresTest = postAccidentTestRequiredByRule(accident);
  const testEligibility = postAccidentTestEligibility(accident);
  const triageLabel = (value: boolean | null) =>
    value === null ? "Needs review" : value ? "Yes" : "No";
  const testRequirement = !accident.driverNameSnapshot?.trim()
    ? "No driver identified — needs review"
    : accident.driverCondition === "Fatality"
      ? "Not applicable to a non-surviving driver"
      : testEligibility === "Unknown"
        ? accident.drugTestRequired
          ? "Required by carrier policy; federal eligibility needs review"
          : "Needs DER/compliance review"
        : testEligibility === "NotEligible"
          ? accident.drugTestRequired
            ? "Required by carrier policy"
            : "Not required under §382.303(b) based on recorded scope"
          : ruleRequiresTest
            ? "Required by §382.303(b)"
            : accident.drugTestRequired
              ? "Required by carrier policy"
              : "Not triggered by the recorded §382.303(b) facts";
  const refusedSeedSkips = seedSkipsFromError(seed.error);
  const recordability = dotRecordableDisplay(accident);

  const setArchived = async (archived: boolean) => {
    const expectedVersion = accident.version;
    const accepted = await confirm({
      title: archived ? `Archive ${accident.accidentNumber}?` : `Restore ${accident.accidentNumber}?`,
      body: archived
        ? "This removes it from the default register. Live claims must be voided or detached first; no history is deleted."
        : "This returns the entry to the active accident register.",
      confirmLabel: archived ? "Archive" : "Restore",
      destructive: archived,
    });
    if (accepted) archive.mutate({ expectedVersion, archived });
  };

  const links = subjectLinks(accident);
  return (
    <div className="space-y-6" data-testid="accident-detail">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={recordability === "DOT recordable" ? "error" : "neutral"}>{recordability}</Badge>
        <Badge variant={accident.preventability ? "info" : "neutral"}>{preventabilityDisplay(accident.preventability)}</Badge>
        {accident.archivedAt ? <Badge variant="neutral">Archived {formatDateUTC(accident.archivedAt)}</Badge> : null}
      </div>

      {accident.archivedAt ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3 text-sm">
          <span className="text-muted-foreground">Archived for retention. Its load and other cited records remain protected from deletion.</span>
          {canAdjudicate ? <Button size="sm" variant="outline" disabled={editInteractionLocked} isLoading={archive.isPending} onClick={() => void setArchived(false)}>Restore</Button> : null}
        </div>
      ) : null}

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Register facts</h3>
        <Fact label="Occurred">{occurredDisplay(accident)}</Fact>
        <Fact label="Location">{locationDisplay(accident)}{accident.locationNote ? ` · ${accident.locationNote}` : ""}</Fact>
        <Fact label="Driver condition">{driverConditionDisplay(accident.driverCondition)}</Fact>
        <Fact label="Injuries / fatalities"><span className="tabular-nums">{accident.injuries} / {accident.fatalities}</span></Fact>
        <Fact label="Disabling damage / hazmat">{accident.towAway ? "Transported away by tow truck or another motor vehicle" : "No qualifying disabling-damage transport"} · {accident.hazmatRelease ? "Hazmat released" : "No hazmat release"}</Fact>
        <Fact label="Subjects">{links.length ? <span className="flex flex-wrap justify-end gap-x-2">{links.map((link, index) => <React.Fragment key={index}>{link}</React.Fragment>)}</span> : "—"}</Fact>
        <Fact label="Recorded by">{accident.recordedByEmail ?? "—"}</Fact>
        <Fact label="Created / updated">{formatDateUTC(accident.createdAt)} / {formatDateUTC(accident.updatedAt)}</Fact>
      </section>

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Cargo on the deck</h3>
        {(accident.cargoVinSnapshot ?? []).length ? (
          <ul className="space-y-1 rounded-md border border-border p-3 font-mono text-xs">
            {accident.cargoVinSnapshot!.map((vehicle) => <li key={vehicle.vehicleId}>{vehicle.vin ?? vehicle.label ?? `Vehicle ${vehicle.position}`}</li>)}
          </ul>
        ) : <p className="text-sm text-muted-foreground">No cargo VIN snapshot.</p>}
      </section>

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Police and controlled-substances testing</h3>
        <Fact label="Agency / report #">{accident.policeAgency ?? "—"} / {accident.policeReportNumber ?? "—"}</Fact>
        <Fact label="CMV driver received qualifying citation within 32h">{accident.driverReceivedMovingTrafficCitationWithin32Hours ? "Yes" : "No"}</Fact>
        <Fact label="Public-road CMV in commerce">{triageLabel(accident.operatedOnPublicRoadInCommerce)}</Fact>
        <Fact label="Part 382-covered safety-sensitive driver">{triageLabel(accident.part382CoveredAndSafetySensitive)}</Fact>
        <Fact label="Excluded activity only">{triageLabel(accident.excludedActivityOnly)}</Fact>
        <Fact label="§382.303(b) eligibility">{testEligibility === "Unknown" ? "Needs review" : testEligibility === "Eligible" ? "Eligible" : "Not eligible"}</Fact>
        <Fact label="Controlled-substances test">{testRequirement}</Fact>
        <Fact label="Test completed">{accident.drugTestCompletedOn ? formatDateUTC(accident.drugTestCompletedOn) : "—"}</Fact>
        {accident.policeReports.length ? (
          <ol className="space-y-2" aria-label="Accident report attachments">
            {accident.policeReports.map((report, index) => (
              <li key={report.versionId} className="space-y-1.5 rounded-md border border-border p-2">
                <Button href={complianceVersionDownloadUrl(report.versionId)} target="_blank" rel="noopener noreferrer" variant="outline" size="sm">
                  <DownloadSimple weight="bold" /> {report.filename ?? `Download report ${accident.policeReports.length - index}`}
                </Button>
                <p className="text-xs text-muted-foreground">
                  Attached by {report.recordedByEmail ?? "unknown user"} on {formatDateUTC(report.attachedAt)}
                </p>
              </li>
            ))}
          </ol>
        ) : <p className="text-sm text-muted-foreground">No police, governmental, or insurer report attached.</p>}
        {canWrite ? (
          <div className="flex items-center gap-2">
            <Input type="file" aria-label="Police report file" accept=".pdf,.png,.jpg,.jpeg,.webp,.heic" disabled={upload.isPending || editInteractionLocked} onClick={(event) => { setPickerVersion(accident.version); setFileSelection(null); event.currentTarget.value = ""; }} onChange={(event) => { const file = event.target.files?.[0]; setFileSelection(file ? { file, expectedVersion: pickerVersion ?? accident.version } : null); }} />
            <Button size="sm" variant="outline" disabled={!fileSelection || editInteractionLocked} isLoading={upload.isPending} onClick={() => fileSelection && upload.mutate(fileSelection)}>
              <UploadSimple weight="bold" /> Attach report
            </Button>
          </div>
        ) : null}
        {editInteractionLocked ? <p className="text-xs text-muted-foreground">Save or discard register edits before attaching a report.</p> : null}
        {upload.error ? <p role="alert" className="text-sm text-danger">{upload.error.message}</p> : null}
      </section>

      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Claims ({accident.claimCount} live)</h3>
          {canSeed ? <Button size="sm" variant="outline" disabled={editInteractionLocked} isLoading={seed.isPending} onClick={() => { setSeedResult(null); seed.mutate({ expectedVersion: accident.version }); }}>Seed cargo claims</Button> : null}
        </div>
        {claims.isLoading ? <p className="text-sm text-muted-foreground">Loading claims…</p> : claims.error ? <p className="text-sm text-danger">{claims.error.message}</p> : (claims.data?.items ?? []).length ? (
          <ul className="space-y-1">
            {claims.data!.items.map((claim) => <li key={claim.id}><Link className="text-sm font-medium hover:underline" href={`/claims/${encodeURIComponent(claim.id)}`}>{claim.claimNumber}</Link> <Badge variant="neutral">{claim.status}</Badge></li>)}
          </ul>
        ) : <p className="text-sm text-muted-foreground">No live claims attached.</p>}
        {seed.error ? <p role="alert" className="text-sm text-danger">{seed.error.message}</p> : null}
        {refusedSeedSkips.length ? (
          <SeedResults
            result={{ created: [], existing: [], skipped: refusedSeedSkips, accident: { version: accident.version } }}
            cargo={accident.cargoVinSnapshot}
          />
        ) : null}
        {seedResult ? <SeedResults result={seedResult} cargo={accident.cargoVinSnapshot} /> : null}
      </section>

      {accident.narrative ? <section className="space-y-2"><h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Narrative</h3><p className="whitespace-pre-wrap text-sm">{accident.narrative}</p></section> : null}
      {canWrite ? <section className="space-y-3 border-t border-border pt-5"><h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Edit register entry</h3><AccidentForm accident={accident} role={me?.role} onInteractionLockChange={setEditInteractionLocked} /></section> : null}
      {archive.error ? <p role="alert" className="text-sm text-danger">{archive.error.message}</p> : null}
      {!accident.archivedAt && canAdjudicate ? <div className="flex justify-end border-t border-border pt-4"><Button variant="ghost" disabled={editInteractionLocked} isLoading={archive.isPending} onClick={() => void setArchived(true)}>Archive accident</Button></div> : null}
    </div>
  );
}

export function AccidentDetailDrawer({
  accidentId,
  open,
  onClose,
}: {
  accidentId: string | null;
  open: boolean;
  onClose: () => void;
}) {
  const query = useAccident(accidentId);
  return (
    <Drawer open={open} onClose={onClose} placement="right" width={620} title={query.data?.accident.accidentNumber ?? "Accident"}>
      {accidentId ? <DetailBody key={accidentId} id={accidentId} /> : null}
    </Drawer>
  );
}
