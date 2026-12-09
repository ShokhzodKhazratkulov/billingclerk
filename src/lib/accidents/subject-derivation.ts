/**
 * Client-safe provenance for subjects inferred from a selected load or trip.
 * A later source change may replace an inferred value, but never an explicit
 * operator choice (including an explicit `null` bobtail choice).
 */
export type AccidentSubjectKey =
  | "driverId"
  | "truckId"
  | "trailerId";

export type AccidentSubjectSource = "load" | "trip" | "manual" | null;

export interface AccidentSubjectValues {
  driverId: string | null;
  truckId: string | null;
  trailerId: string | null;
  tripId: string | null;
  loadId: string | null;
}

export interface AccidentSubjectProvenance {
  driverId: AccidentSubjectSource;
  truckId: AccidentSubjectSource;
  trailerId: AccidentSubjectSource;
  tripId: AccidentSubjectSource;
}

type LoadSubjects = Pick<
  AccidentSubjectValues,
  "driverId" | "truckId" | "trailerId" | "tripId"
>;
type TripSubjects = Pick<
  AccidentSubjectValues,
  "driverId" | "truckId" | "trailerId"
>;

const SUBJECT_KEYS: readonly AccidentSubjectKey[] = [
  "driverId",
  "truckId",
  "trailerId",
];

export function initialSubjectProvenance(
  values: AccidentSubjectValues,
  origin: "blank" | "load" | "stored"
): AccidentSubjectProvenance {
  if (origin === "load") {
    return {
      driverId: "load",
      truckId: "load",
      trailerId: "load",
      tripId: "load",
    };
  }
  if (origin === "stored") {
    return {
      driverId: values.driverId === null ? null : "manual",
      truckId: values.truckId === null ? null : "manual",
      trailerId: values.trailerId === null ? null : "manual",
      tripId: values.tripId === null ? null : "manual",
    };
  }
  return { driverId: null, truckId: null, trailerId: null, tripId: null };
}

export function markSubjectManual(
  provenance: AccidentSubjectProvenance,
  key: keyof AccidentSubjectProvenance
): AccidentSubjectProvenance {
  return { ...provenance, [key]: "manual" };
}

export function deriveSubjectsFromLoad<T extends AccidentSubjectValues>(
  current: T,
  provenance: AccidentSubjectProvenance,
  loadId: string | null,
  load: LoadSubjects | null
): {
  values: T;
  provenance: AccidentSubjectProvenance;
} {
  const values = { ...current, loadId } as T;
  const nextProvenance = { ...provenance };
  const keys: readonly (AccidentSubjectKey | "tripId")[] = [
    ...SUBJECT_KEYS,
    "tripId",
  ];
  for (const key of keys) {
    if (provenance[key] === null || provenance[key] === "load") {
      values[key] = load?.[key] ?? null;
      nextProvenance[key] = "load";
    }
  }
  return { values, provenance: nextProvenance };
}

export function deriveSubjectsFromTrip<T extends AccidentSubjectValues>(
  current: T,
  provenance: AccidentSubjectProvenance,
  tripId: string | null,
  trip: TripSubjects | null
): {
  values: T;
  provenance: AccidentSubjectProvenance;
} {
  const values = { ...current, tripId } as T;
  const nextProvenance: AccidentSubjectProvenance = {
    ...provenance,
    tripId: "manual",
  };
  for (const key of SUBJECT_KEYS) {
    if (provenance[key] !== "manual") {
      values[key] = trip?.[key] ?? null;
      nextProvenance[key] = "trip";
    }
  }
  return { values, provenance: nextProvenance };
}
