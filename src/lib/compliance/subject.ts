/**
 * The compliance subject union and the two small projections every reader and
 * writer needs from it: a Prisma `where` fragment and the literal column data
 * for an insert. One place to spell "which subject" so a query and a write can
 * never disagree about which columns carry the id (C-17).
 *
 * client-safe: imports only catalog.ts's type. No server import.
 */
import type { ComplianceSubjectType } from "./catalog";

export type ComplianceSubject =
  | { type: "Driver"; id: string }
  | { type: "Truck"; id: string }
  | { type: "Trailer"; id: string }
  | { type: "Org" };

export function subjectType(subject: ComplianceSubject): ComplianceSubjectType {
  return subject.type;
}

/** The `where` fragment identifying every ComplianceDoc row for this subject
 *  (org scoping is the caller's job — every query here still needs `orgId`). */
export function subjectWhere(subject: ComplianceSubject): {
  subjectType: ComplianceSubjectType;
  driverId?: string;
  truckId?: string;
  trailerId?: string;
} {
  if (subject.type === "Driver") return { subjectType: "Driver", driverId: subject.id };
  if (subject.type === "Truck") return { subjectType: "Truck", truckId: subject.id };
  if (subject.type === "Trailer") return { subjectType: "Trailer", trailerId: subject.id };
  return { subjectType: "Org" };
}

/** The literal column values for a NEW ComplianceDoc row. Every non-subject id
 *  column is explicit `null` — never omitted — so an insert can never leave a
 *  stale id from a copy-pasted literal. Mirrors ComplianceDoc_subject_check. */
export function subjectData(subject: ComplianceSubject): {
  subjectType: ComplianceSubjectType;
  driverId: string | null;
  truckId: string | null;
  trailerId: string | null;
} {
  return {
    subjectType: subject.type,
    driverId: subject.type === "Driver" ? subject.id : null,
    truckId: subject.type === "Truck" ? subject.id : null,
    trailerId: subject.type === "Trailer" ? subject.id : null,
  };
}
