import "server-only";

import { Prisma, type Accident } from "@prisma/client";
import type { OrgSession } from "@/lib/require-auth";
import { logAction } from "@/lib/audit";
import { parseDateDayStrict } from "@/lib/date-utils";
import {
  upsertSlotAndVersion,
  type ComplianceWriteRefusal,
} from "@/lib/compliance/write";
import { resolveStorageWriteIntentInTx } from "@/lib/storage-write-intent";
import { countLiveClaimsCitingAccident } from "@/lib/claims/claim-evidence-guard";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { allocateAccidentNumber } from "./accident-numbering";
import { accidentCreateFingerprint } from "./create-fingerprint";
import { findByCreateRequestId, replayCreate } from "./create-replay";
import {
  conditionContradictsCounts,
  minimumCountsForCondition,
  postAccidentTestRequiredByRule,
} from "./rules";
import {
  type DriverCondition,
  type Preventability,
} from "./vocabulary";
import {
  refuse,
  type AccidentRefusal,
  type AccidentResult,
} from "./refusal";
import type {
  AccidentCreateInput,
  AccidentFactPatch,
} from "./validation";
import {
  lockAccident,
  resolveSubjects,
  snapshotCargo,
} from "./write-support";
import {
  assertAdjudicationAccess,
  auditContext,
  derivedDrugTestRequired,
  owns,
  validateDotRegisterIdentity,
} from "./write-policy";

type Tx = Prisma.TransactionClient;

export interface AccidentActor {
  session: OrgSession;
  route: string;
  ip?: string;
  userAgent?: string;
}

export type AccidentMutationResult = AccidentResult<{ accident: Accident }>;
export type AccidentCreateResult = AccidentResult<{
  accident: Accident;
  replayed: boolean;
}>;

export type AttachPoliceReportResult =
  | {
      ok: true;
      accident: Accident;
      version: { id: string; filename: string | null };
    }
  | { ok: false; refusal: AccidentRefusal | ComplianceWriteRefusal };

export async function createAccident(
  tx: Tx,
  orgId: string,
  input: AccidentCreateInput,
  actor: AccidentActor,
  adjudicationAllowed: boolean
): Promise<AccidentCreateResult> {
  assertAdjudicationAccess(input, adjudicationAllowed);
  const fingerprint = accidentCreateFingerprint(input);
  const replay = await findByCreateRequestId(tx, orgId, input.requestId);
  if (replay) return replayCreate(replay, input.requestId, fingerprint);

  if (conditionContradictsCounts(input.driverCondition, input)) {
    return refuse("condition-contradicts-counts", {
      minimum: minimumCountsForCondition(input.driverCondition),
    });
  }
  const occurredOn = parseDateDayStrict(input.occurredOn);
  if (!occurredOn) throw new Error("validated occurredOn did not parse");
  const state = input.state?.trim() || null;
  const city = input.city?.trim() || null;

  const subjects = await resolveSubjects(
    tx,
    orgId,
    {
      driverId: input.driverId,
      truckId: input.truckId,
      trailerId: input.trailerId,
      tripId: input.tripId,
      loadId: input.loadId,
    },
    true
  );
  if (!subjects.ok) return { ok: false, refusal: subjects.refusal };

  const driverNameSnapshot = subjects.ids.driverId
    ? subjects.driverName
    : input.driverNameSnapshot?.trim() || null;
  const registerIdentity = validateDotRegisterIdentity({
    ...input,
    driverNameSnapshot,
    city,
    state,
  });
  if (!registerIdentity.ok) return registerIdentity;

  const drugTest = derivedDrugTestRequired({
    driverNameSnapshot,
    driverCondition: input.driverCondition,
    fatalities: input.fatalities,
    injuries: input.injuries,
    towAway: input.towAway,
    driverReceivedMovingTrafficCitationWithin32Hours:
      input.driverReceivedMovingTrafficCitationWithin32Hours,
    operatedOnPublicRoadInCommerce:
      input.operatedOnPublicRoadInCommerce,
    part382CoveredAndSafetySensitive:
      input.part382CoveredAndSafetySensitive,
    excludedActivityOnly: input.excludedActivityOnly,
    requested: input.drugTestRequired,
  });
  if (!drugTest.ok) return drugTest;
  if (input.drugTestCompletedOn && !drugTest.required) {
    if (
      !driverNameSnapshot ||
      input.driverCondition === "Fatality"
    ) {
      return refuse("drug-test-driver-ineligible", {
        field: "drugTestCompletedOn",
        reason: driverNameSnapshot
          ? "driver-not-surviving"
          : "driver-required",
      });
    }
    return refuse("drug-test-required-by-rule", {
      field: "drugTestCompletedOn",
    });
  }

  const cargoVinSnapshot = await snapshotCargo(
    tx,
    orgId,
    subjects.ids.loadId
  );
  await tx.$executeRaw`SAVEPOINT accident_create`;
  let accidentNumber: string;
  let accident: Accident;
  try {
    accidentNumber = await allocateAccidentNumber(tx, orgId, occurredOn);
    accident = await tx.accident.create({
      data: {
        orgId,
        accidentNumber,
        createRequestId: input.requestId,
        createFingerprint: fingerprint,
        occurredOn,
        occurredTime: input.occurredTime ?? null,
        state,
        city,
        locationNote: input.locationNote ?? null,
        ...subjects.ids,
        driverNameSnapshot,
        fatalities: input.fatalities,
        injuries: input.injuries,
        towAway: input.towAway,
        hazmatRelease: input.hazmatRelease,
        driverCondition: input.driverCondition,
        policeAgency: input.policeAgency ?? null,
        policeReportNumber: input.policeReportNumber ?? null,
        driverReceivedMovingTrafficCitationWithin32Hours:
          input.driverReceivedMovingTrafficCitationWithin32Hours,
        operatedOnPublicRoadInCommerce:
          input.operatedOnPublicRoadInCommerce,
        part382CoveredAndSafetySensitive:
          input.part382CoveredAndSafetySensitive,
        excludedActivityOnly: input.excludedActivityOnly,
        drugTestRequired: drugTest.required,
        drugTestCompletedOn: input.drugTestCompletedOn
          ? parseDateDayStrict(input.drugTestCompletedOn)
          : null,
        preventability: input.preventability ?? null,
        cargoVinSnapshot: cargoVinSnapshot ?? Prisma.DbNull,
        narrative: input.narrative ?? null,
        recordedByEmail: actor.session.email || null,
        version: 0,
      },
    });
    await tx.$executeRaw`RELEASE SAVEPOINT accident_create`;
  } catch (error) {
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT accident_create`;
    await tx.$executeRaw`RELEASE SAVEPOINT accident_create`;
    if (!isUniqueViolation(error)) throw error;
    const winner = await findByCreateRequestId(tx, orgId, input.requestId);
    if (!winner) throw error;
    return replayCreate(winner, input.requestId, fingerprint);
  }
  await logAction(
    actor.session,
    {
      action: "accident.create",
      entityType: "Accident",
      entityId: accident.id,
      changes: {
        after: {
          accidentNumber,
          occurredOn,
          ...subjects.ids,
          driverNameSnapshot,
          fatalities: accident.fatalities,
          injuries: accident.injuries,
          towAway: accident.towAway,
          hazmatRelease: accident.hazmatRelease,
          driverCondition: accident.driverCondition,
          driverReceivedMovingTrafficCitationWithin32Hours:
            accident.driverReceivedMovingTrafficCitationWithin32Hours,
          drugTestRequired: accident.drugTestRequired,
        },
      },
      ...auditContext(actor),
    },
    tx
  );
  return { ok: true, accident, replayed: false };
}

export async function updateAccident(
  tx: Tx,
  orgId: string,
  id: string,
  expectedVersion: number,
  patch: AccidentFactPatch,
  actor: AccidentActor,
  adjudicationAllowed: boolean
): Promise<AccidentMutationResult> {
  assertAdjudicationAccess(patch, adjudicationAllowed);
  const row = await lockAccident(tx, orgId, id);
  if (!row) return refuse("not-found");
  if (row.version !== expectedVersion) {
    return refuse("stale-version", { currentVersion: row.version });
  }
  if (row.archivedAt) return refuse("archived");

  const occurredOn = patch.occurredOn
    ? parseDateDayStrict(patch.occurredOn)
    : row.occurredOn;
  if (!occurredOn) throw new Error("validated occurredOn did not parse");
  const state = owns(patch, "state")
    ? patch.state?.trim() || null
    : row.state;
  const city = owns(patch, "city")
    ? patch.city?.trim() || null
    : row.city;
  const occurredChanged = occurredOn.getTime() !== row.occurredOn.getTime();
  if (
    occurredChanged &&
    occurredOn.getUTCFullYear() !== row.occurredOn.getUTCFullYear()
  ) {
    return refuse("accident-year-immutable", {
      currentYear: row.occurredOn.getUTCFullYear(),
      requestedYear: occurredOn.getUTCFullYear(),
    });
  }

  const fatalities = patch.fatalities ?? row.fatalities;
  const injuries = patch.injuries ?? row.injuries;
  const towAway = patch.towAway ?? row.towAway;
  const driverReceivedMovingTrafficCitationWithin32Hours =
    patch.driverReceivedMovingTrafficCitationWithin32Hours ??
    row.driverReceivedMovingTrafficCitationWithin32Hours;
  const operatedOnPublicRoadInCommerce = owns(
    patch,
    "operatedOnPublicRoadInCommerce"
  )
    ? patch.operatedOnPublicRoadInCommerce ?? null
    : row.operatedOnPublicRoadInCommerce;
  const part382CoveredAndSafetySensitive = owns(
    patch,
    "part382CoveredAndSafetySensitive"
  )
    ? patch.part382CoveredAndSafetySensitive ?? null
    : row.part382CoveredAndSafetySensitive;
  const excludedActivityOnly = owns(patch, "excludedActivityOnly")
    ? patch.excludedActivityOnly ?? null
    : row.excludedActivityOnly;
  const driverCondition = (patch.driverCondition ??
    row.driverCondition) as DriverCondition;
  if (
    conditionContradictsCounts(driverCondition, { fatalities, injuries })
  ) {
    return refuse("condition-contradicts-counts", {
      minimum: minimumCountsForCondition(driverCondition),
    });
  }
  const loadId = owns(patch, "loadId") ? patch.loadId ?? null : row.loadId;
  const loadChanged = loadId !== row.loadId;
  if (loadChanged || occurredChanged) {
    const liveClaims = await countLiveClaimsCitingAccident(tx, orgId, id);
    if (liveClaims > 0) {
      return refuse("accident-has-live-claims", { liveClaims });
    }
  }
  const subjects = await resolveSubjects(
    tx,
    orgId,
    {
      driverId: owns(patch, "driverId")
        ? patch.driverId ?? null
        : row.driverId,
      truckId: owns(patch, "truckId") ? patch.truckId ?? null : row.truckId,
      trailerId: owns(patch, "trailerId")
        ? patch.trailerId ?? null
        : row.trailerId,
      tripId: owns(patch, "tripId") ? patch.tripId ?? null : row.tripId,
      loadId,
    },
    false
  );
  if (!subjects.ok) return { ok: false, refusal: subjects.refusal };

  const driverChanged = subjects.ids.driverId !== row.driverId;
  const fallbackDriverName = owns(patch, "driverNameSnapshot")
    ? patch.driverNameSnapshot?.trim() || null
    : row.driverNameSnapshot;
  const driverNameSnapshot = subjects.ids.driverId
    ? driverChanged || !row.driverNameSnapshot
      ? subjects.driverName
      : row.driverNameSnapshot
    : fallbackDriverName;
  const registerIdentity = validateDotRegisterIdentity({
    fatalities,
    injuries,
    towAway,
    operatedOnPublicRoadInCommerce,
    excludedActivityOnly,
    driverNameSnapshot,
    city,
    state,
  });
  if (!registerIdentity.ok) return registerIdentity;

  const oldRule = postAccidentTestRequiredByRule({
    driverNameSnapshot: row.driverNameSnapshot,
    driverCondition: row.driverCondition as DriverCondition,
    fatalities: row.fatalities,
    injuries: row.injuries,
    towAway: row.towAway,
    driverReceivedMovingTrafficCitationWithin32Hours:
      row.driverReceivedMovingTrafficCitationWithin32Hours,
    operatedOnPublicRoadInCommerce:
      row.operatedOnPublicRoadInCommerce,
    part382CoveredAndSafetySensitive:
      row.part382CoveredAndSafetySensitive,
    excludedActivityOnly: row.excludedActivityOnly,
  });
  const requestedDrugTest = owns(patch, "drugTestRequired")
    ? patch.drugTestRequired
    : row.drugTestRequired && !oldRule
      ? true
      : undefined;
  const drugTest = derivedDrugTestRequired({
    driverNameSnapshot,
    driverCondition,
    fatalities,
    injuries,
    towAway,
    driverReceivedMovingTrafficCitationWithin32Hours,
    operatedOnPublicRoadInCommerce,
    part382CoveredAndSafetySensitive,
    excludedActivityOnly,
    requested: requestedDrugTest,
  });
  if (!drugTest.ok) return drugTest;
  const drugTestCompletedOn = owns(patch, "drugTestCompletedOn")
    ? patch.drugTestCompletedOn
      ? parseDateDayStrict(patch.drugTestCompletedOn)
      : null
    : row.drugTestCompletedOn;
  if (drugTestCompletedOn && !drugTest.required) {
    if (!driverNameSnapshot || driverCondition === "Fatality") {
      return refuse("drug-test-driver-ineligible", {
        field: "drugTestCompletedOn",
        reason: driverNameSnapshot
          ? "driver-not-surviving"
          : "driver-required",
      });
    }
    return refuse("drug-test-required-by-rule", {
      field: "drugTestCompletedOn",
    });
  }
  const cargoVinSnapshot = loadChanged
    ? await snapshotCargo(tx, orgId, loadId)
    : row.cargoVinSnapshot;

  const data: Prisma.AccidentUncheckedUpdateInput = {
    occurredOn,
    occurredTime: owns(patch, "occurredTime")
      ? patch.occurredTime ?? null
      : row.occurredTime,
    state,
    city,
    locationNote: owns(patch, "locationNote")
      ? patch.locationNote ?? null
      : row.locationNote,
    ...subjects.ids,
    driverNameSnapshot,
    fatalities,
    injuries,
    towAway,
    hazmatRelease: patch.hazmatRelease ?? row.hazmatRelease,
    driverCondition,
    policeAgency: owns(patch, "policeAgency")
      ? patch.policeAgency ?? null
      : row.policeAgency,
    policeReportNumber: owns(patch, "policeReportNumber")
      ? patch.policeReportNumber ?? null
      : row.policeReportNumber,
    driverReceivedMovingTrafficCitationWithin32Hours,
    operatedOnPublicRoadInCommerce,
    part382CoveredAndSafetySensitive,
    excludedActivityOnly,
    drugTestRequired: drugTest.required,
    drugTestCompletedOn,
    preventability: owns(patch, "preventability")
      ? (patch.preventability ?? null)
      : (row.preventability as Preventability | null),
    cargoVinSnapshot:
      cargoVinSnapshot === null ? Prisma.DbNull : cargoVinSnapshot,
    narrative: owns(patch, "narrative")
      ? patch.narrative ?? null
      : row.narrative,
    version: expectedVersion + 1,
  };
  const accident = await tx.accident.update({
    where: { id, orgId },
    data,
  });
  await logAction(
    actor.session,
    {
      action: "accident.update",
      entityType: "Accident",
      entityId: id,
      changes: {
        before: { version: row.version },
        after: { version: accident.version, fields: Object.keys(patch) },
      },
      ...auditContext(actor),
    },
    tx
  );
  return { ok: true, accident };
}

export async function setAccidentArchived(
  tx: Tx,
  orgId: string,
  id: string,
  expectedVersion: number,
  archived: boolean,
  actor: AccidentActor,
  now: Date = new Date()
): Promise<AccidentMutationResult> {
  const row = await lockAccident(tx, orgId, id);
  if (!row) return refuse("not-found");
  if (row.version !== expectedVersion) {
    return refuse("stale-version", { currentVersion: row.version });
  }
  if (archived && row.archivedAt) return refuse("archived");
  if (!archived && !row.archivedAt) return refuse("not-archived");
  if (archived) {
    const liveClaims = await countLiveClaimsCitingAccident(tx, orgId, id);
    if (liveClaims > 0) {
      return refuse("accident-has-live-claims", { liveClaims });
    }
  }
  const accident = await tx.accident.update({
    where: { id, orgId },
    data: {
      archivedAt: archived ? now : null,
      version: expectedVersion + 1,
    },
  });
  await logAction(
    actor.session,
    {
      action: archived ? "accident.archive" : "accident.restore",
      entityType: "Accident",
      entityId: id,
      changes: {
        before: { archivedAt: row.archivedAt },
        after: { archivedAt: accident.archivedAt },
      },
      ...auditContext(actor),
    },
    tx
  );
  return { ok: true, accident };
}

export async function bumpAccidentVersion(
  tx: Tx,
  orgId: string,
  id: string,
  expectedVersion: number
): Promise<number> {
  const version = expectedVersion + 1;
  await tx.accident.update({
    where: { id, orgId },
    data: { version },
  });
  return version;
}

export async function attachPoliceReport(
  tx: Tx,
  orgId: string,
  id: string,
  expectedVersion: number,
  input: { fileKey: string; filename: string },
  actor: AccidentActor
): Promise<AttachPoliceReportResult> {
  const row = await lockAccident(tx, orgId, id);
  if (!row) return refuse("not-found");
  if (row.version !== expectedVersion) {
    return refuse("stale-version", { currentVersion: row.version });
  }
  if (row.archivedAt) return refuse("archived");

  const write = await upsertSlotAndVersion(tx, orgId, {
    subject: { type: "Org" },
    category: "AccidentReport",
    fields: {
      filename: input.filename,
      documentNumber: row.policeReportNumber,
      notes: `Accident ${row.accidentNumber}`,
    },
    fileKey: input.fileKey,
    recordedByEmail: actor.session.email || null,
    allowInternal: true,
  });
  if (!write.ok) return write;

  await tx.accidentPoliceReport.create({
    data: {
      orgId,
      accidentId: id,
      docVersionId: write.version.id,
    },
  });

  const accident = await tx.accident.update({
    where: { id, orgId },
    data: {
      policeReportVersionId: write.version.id,
      version: expectedVersion + 1,
    },
  });
  await resolveStorageWriteIntentInTx(
    tx,
    orgId,
    input.fileKey,
    "accident-police-report"
  );
  await logAction(
    actor.session,
    {
      action: "accident.policeReport.attach",
      entityType: "Accident",
      entityId: id,
      changes: {
        after: {
          versionId: write.version.id,
          filename: input.filename,
          supersededVersionId: write.supersededVersionId,
        },
      },
      ...auditContext(actor),
    },
    tx
  );
  return {
    ok: true,
    accident,
    version: { id: write.version.id, filename: write.version.filename },
  };
}
