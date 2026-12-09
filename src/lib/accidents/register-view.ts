import {
  addYearsUTC,
  formatDateUTC,
  parseDateDayStrict,
  startOfDayUTC,
  toDayStringUTC,
} from "@/lib/date-utils";
import {
  dotRecordability,
  postAccidentTestEligibility,
  type DotRecordability,
} from "./rules";
import {
  DRIVER_CONDITION_LABELS,
  PREVENTABILITY_LABELS,
  REGISTER_RETENTION_YEARS,
  type DriverCondition,
  type Preventability,
} from "./vocabulary";

export interface AccidentRow {
  id: string;
  accidentNumber: string;
  occurredOn: string;
  occurredTime: string | null;
  state: string | null;
  city: string | null;
  locationNote: string | null;
  driverId: string | null;
  driverNameSnapshot: string | null;
  truckId: string | null;
  truckUnitNumber: string | null;
  trailerId: string | null;
  trailerUnitNumber: string | null;
  tripId: string | null;
  tripNumber: string | null;
  loadId: string | null;
  loadNumber: string | null;
  fatalities: number;
  injuries: number;
  towAway: boolean;
  hazmatRelease: boolean;
  driverCondition: DriverCondition;
  policeAgency: string | null;
  policeReportNumber: string | null;
  driverReceivedMovingTrafficCitationWithin32Hours: boolean;
  operatedOnPublicRoadInCommerce: boolean | null;
  part382CoveredAndSafetySensitive: boolean | null;
  excludedActivityOnly: boolean | null;
  drugTestRequired: boolean;
  drugTestCompletedOn: string | null;
  preventability: Preventability | null;
  cargoVinSnapshot: Array<{
    vehicleId: string;
    vin: string | null;
    label: string | null;
    position: number;
  }> | null;
  narrative: string | null;
  policeReport: {
    versionId: string;
    filename: string | null;
    recordedByEmail: string | null;
    createdAt: string;
  } | null;
  policeReports: Array<{
    versionId: string;
    filename: string | null;
    recordedByEmail: string | null;
    createdAt: string;
    attachedAt: string;
  }>;
  archivedAt: string | null;
  version: number;
  recordedByEmail: string | null;
  createdAt: string;
  updatedAt: string;
  claimCount: number;
}

export function preventabilityDisplay(value: Preventability | null): string {
  return value === null ? "Not adjudicated" : PREVENTABILITY_LABELS[value];
}

export function driverConditionDisplay(value: DriverCondition): string {
  return DRIVER_CONDITION_LABELS[value];
}

export function occurredDisplay(
  row: Pick<AccidentRow, "occurredOn" | "occurredTime">
): string {
  const day = formatDateUTC(row.occurredOn);
  return row.occurredTime ? `${day} ${row.occurredTime}` : day;
}

export function locationDisplay(
  row: Pick<AccidentRow, "city" | "state">
): string {
  return [row.city, row.state].filter(Boolean).join(", ") || "—";
}

export function dotRecordableDisplay(
  row: Pick<
    AccidentRow,
    | "fatalities"
    | "injuries"
    | "towAway"
    | "operatedOnPublicRoadInCommerce"
    | "excludedActivityOnly"
  >
): "DOT recordable" | "Not recordable" | "Needs review" {
  const state = dotRecordability(row);
  return state === "Recordable"
    ? "DOT recordable"
    : state === "NotRecordable"
      ? "Not recordable"
      : "Needs review";
}

export function dotRecordabilityCsv(value: DotRecordability): string {
  return value === "Recordable"
    ? "Yes"
    : value === "NotRecordable"
      ? "No"
      : "Needs review";
}

export function registerWindowStart(now: Date): Date {
  return startOfDayUTC(addYearsUTC(now, -REGISTER_RETENTION_YEARS));
}

export function resolveRegisterWindow(
  now: Date,
  from?: string | null,
  to?: string | null
): { from: Date; to: Date } | null {
  const start = from ? parseDateDayStrict(from) : registerWindowStart(now);
  const end = to ? parseDateDayStrict(to) : startOfDayUTC(now);
  if (!start || !end || start > end) return null;
  return { from: start, to: end };
}

export const REGISTER_CSV_HEADER = [
  "Register #",
  "Date of accident",
  "Time (local, as reported)",
  "City",
  "State",
  "Driver",
  "Injuries",
  "Fatalities",
  "Hazmat released (excl. fuel tanks)",
  "Disabling damage required transport away by tow truck/other motor vehicle",
  "DOT recordable",
  "Driver condition",
  "Truck",
  "Trailer",
  "Trip",
  "Load",
  "Cargo VINs",
  "Police agency",
  "Police report #",
  "CMV driver received moving-traffic citation within 32h",
  "CMV operated on public road in commerce",
  "Driver Part 382-covered and performing safety-sensitive functions",
  "Excluded activity only",
  "§382.303(b) eligibility",
  "Controlled-substances test required",
  "Controlled-substances test completed",
  "Preventability",
  "Report attachments on file",
  "Live claims",
  "Recorded by",
  "Created",
] as const;

function triStateCsv(value: boolean | null): string {
  return value === null ? "Needs review" : value ? "Yes" : "No";
}

export function registerCsvRow(row: AccidentRow): string[] {
  return [
    row.accidentNumber,
    formatDateUTC(row.occurredOn),
    row.occurredTime ?? "",
    row.city ?? "",
    row.state ?? "",
    row.driverNameSnapshot ?? "",
    String(row.injuries),
    String(row.fatalities),
    row.hazmatRelease ? "Yes" : "No",
    row.towAway ? "Yes" : "No",
    dotRecordabilityCsv(dotRecordability(row)),
    driverConditionDisplay(row.driverCondition),
    row.truckUnitNumber ?? "",
    row.trailerUnitNumber ?? "",
    row.tripNumber ?? "",
    row.loadNumber ?? "",
    (row.cargoVinSnapshot ?? [])
      .map((vehicle) => vehicle.vin ?? vehicle.label ?? "")
      .filter(Boolean)
      .join("; "),
    row.policeAgency ?? "",
    row.policeReportNumber ?? "",
    row.driverReceivedMovingTrafficCitationWithin32Hours ? "Yes" : "No",
    triStateCsv(row.operatedOnPublicRoadInCommerce),
    triStateCsv(row.part382CoveredAndSafetySensitive),
    triStateCsv(row.excludedActivityOnly),
    postAccidentTestEligibility(row),
    row.drugTestRequired ? "Yes" : "No",
    row.drugTestCompletedOn ? formatDateUTC(row.drugTestCompletedOn) : "",
    preventabilityDisplay(row.preventability),
    String(row.policeReports.length),
    String(row.claimCount),
    row.recordedByEmail ?? "",
    formatDateUTC(row.createdAt),
  ];
}

export function registerExportFileName(now: Date): string {
  return `accident-register-${toDayStringUTC(now)}.csv`;
}
