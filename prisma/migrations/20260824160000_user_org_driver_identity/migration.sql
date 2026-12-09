-- D-2026-0824-9: native driver authority belongs to an organization membership,
-- never to a globally verified email address. Expand first: existing driver-role
-- rows are backfilled only when exactly one active Driver in the same org matches.
-- Ambiguous/missing legacy rows remain NULL and the application fails them closed.
BEGIN;

ALTER TABLE public."UserOrganization"
  ADD COLUMN "driverId" TEXT;

ALTER TABLE public."Invitation"
  ADD COLUMN "driverId" TEXT;

WITH exact_matches AS (
  SELECT uo.id AS membership_id, min(d.id) AS driver_id
  FROM public."UserOrganization" uo
  JOIN public."User" u ON u.id = uo."userId"
  JOIN public."Driver" d
    ON d."orgId" = uo."orgId"
   AND lower(d.email) = lower(u.email)
   AND d.status = 'Active'
  WHERE uo.role = 'driver'
  GROUP BY uo.id
  HAVING count(*) = 1
)
UPDATE public."UserOrganization" uo
SET "driverId" = exact_matches.driver_id
FROM exact_matches
WHERE uo.id = exact_matches.membership_id;

WITH exact_matches AS (
  SELECT i.id AS invitation_id, min(d.id) AS driver_id
  FROM public."Invitation" i
  JOIN public."Driver" d
    ON d."orgId" = i."orgId"
   AND lower(d.email) = lower(i.email)
   AND d.status = 'Active'
  WHERE i.role = 'driver'
  GROUP BY i.id
  HAVING count(*) = 1
)
UPDATE public."Invitation" i
SET "driverId" = exact_matches.driver_id
FROM exact_matches
WHERE i.id = exact_matches.invitation_id;

ALTER TABLE public."UserOrganization"
  ADD CONSTRAINT "UserOrganization_orgId_driverId_fkey"
  FOREIGN KEY ("orgId", "driverId")
  REFERENCES public."Driver"("orgId", id)
  ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "UserOrganization_driver_role_check"
  CHECK ("driverId" IS NULL OR role = 'driver');

ALTER TABLE public."Invitation"
  ADD CONSTRAINT "Invitation_orgId_driverId_fkey"
  FOREIGN KEY ("orgId", "driverId")
  REFERENCES public."Driver"("orgId", id)
  ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "Invitation_driver_role_check"
  CHECK ("driverId" IS NULL OR role = 'driver');

CREATE UNIQUE INDEX "UserOrganization_orgId_driverId_key"
  ON public."UserOrganization"("orgId", "driverId");

-- Only one outstanding account claim may target a Driver. Accepted historical
-- invitations do not prevent a later, explicit re-link after offboarding.
CREATE UNIQUE INDEX "Invitation_pending_orgId_driverId_key"
  ON public."Invitation"("orgId", "driverId")
  WHERE "driverId" IS NOT NULL AND "acceptedAt" IS NULL;

CREATE INDEX "Invitation_orgId_driverId_idx"
  ON public."Invitation"("orgId", "driverId");

COMMIT;
