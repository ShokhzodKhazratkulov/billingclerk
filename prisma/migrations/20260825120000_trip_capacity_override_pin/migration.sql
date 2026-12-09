-- D-2026-0825-01 (class C-26): a capacity override accepted at Ready lived only
-- in the "ready" command receipt, which nothing ever read back. Release
-- re-derived readiness WITHOUT it, re-blocked on capacity, and refused with
-- "The Trip changed after it was marked ready" — a permanent dead end with a
-- misleading message. The override now lives on the Trip itself, pinned to the
-- exact plan it approved:
--
--   * capacityOverrideReason     — the operator's stated reason (replayed into
--                                  the readiness evaluator at Release).
--   * capacityOverrideRole       — the role that accepted it, re-authorized
--                                  against CURRENT Trip settings at Release, so
--                                  revoking the right revokes pending overrides.
--   * capacityOverridePlanDigest — sha256 over the capacity-relevant plan
--                                  (trailer identity + nominal capacity, active
--                                  load and vehicle sets, stop id/sequence/
--                                  status, active movement rows). Release
--                                  recomputes it; a mismatch means the plan is
--                                  no longer the one the override approved and
--                                  the override is NOT honored.
--
-- All three nullable and written together. A partial trio is read as "no
-- override" — fail closed. Column-only change on an already RLS-isolated table,
-- so no policy work is required here.
--
-- D-2026-0825-02 (class C-26): TripCompensation.status DEFAULTS to 'Draft', but
-- void only ever loaded status = 'Confirmed' while confirm refused on any
-- non-Voided row. A Draft row therefore wedged the Trip's pay path forever
-- between two contradicting messages. Void now accepts any non-Voided row, which
-- requires 'Voided' to be legal WITHOUT a confirmation timestamp: a discarded
-- draft was never confirmed and must not claim it was. Confirmed -> Voided is
-- unchanged (confirmedAt is already non-null and is retained).
BEGIN;

ALTER TABLE public."Trip"
  ADD COLUMN "capacityOverrideReason" TEXT,
  ADD COLUMN "capacityOverrideRole" TEXT,
  ADD COLUMN "capacityOverridePlanDigest" TEXT;

ALTER TABLE public."Trip"
  ADD CONSTRAINT "Trip_capacity_override_complete_check"
  CHECK (
    ("capacityOverrideReason" IS NULL
      AND "capacityOverrideRole" IS NULL
      AND "capacityOverridePlanDigest" IS NULL)
    OR ("capacityOverrideReason" IS NOT NULL
      AND "capacityOverrideRole" IS NOT NULL
      AND "capacityOverridePlanDigest" IS NOT NULL)
  );

ALTER TABLE public."TripCompensation"
  DROP CONSTRAINT "TripCompensation_status_shape_check";

ALTER TABLE public."TripCompensation"
  ADD CONSTRAINT "TripCompensation_status_shape_check" CHECK (
       ("status" = 'Draft' AND "confirmedAt" IS NULL AND "voidedAt" IS NULL)
    OR ("status" = 'Confirmed' AND "confirmedAt" IS NOT NULL AND "voidedAt" IS NULL)
    OR ("status" = 'Voided' AND "voidedAt" IS NOT NULL)
  );

COMMIT;
