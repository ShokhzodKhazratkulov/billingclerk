-- An Expo token identifies one physical app installation, not one tenant.
-- The original (orgId, expoPushToken) partial unique allowed a phone that
-- switched organizations to remain active in both and receive private alerts
-- from the old tenant. Make ownership global while keeping MobileDevice FORCE
-- RLS: the runtime gets one exact-token transfer primitive, never a global read.
BEGIN;

-- SECURITY DEFINER only crosses FORCE RLS when its owner really is the
-- migration BYPASSRLS role. Fail before changing data if deploy is miswired to
-- rls_app; otherwise the function would appear successful while seeing one org.
DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE rolname = CURRENT_USER
      AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION
      'mobile token ownership migration requires a BYPASSRLS migration role'
      USING ERRCODE = '42501';
  END IF;
END
$preflight$;

-- Invalid legacy values cannot ever be delivered and cannot be claimed by the
-- strict runtime function. Disable them explicitly instead of preserving a
-- misleading Active registration.
UPDATE public."MobileDevice"
SET "expoPushToken" = NULL,
    "status" = 'Disabled',
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "expoPushToken" IS NOT NULL
  AND (
    pg_catalog.char_length("expoPushToken") > 300
    OR "expoPushToken" !~ E'^(ExponentPushToken|ExpoPushToken)\\[[^]]+\\]$'
  );

-- Reconcile any cross-org duplicates before creating the global constraint.
-- The most recently seen Active registration wins; every loser is made
-- non-deliverable. The total ordering makes this rerunnable and deterministic.
WITH ranked AS (
  SELECT
    "id",
    pg_catalog.row_number() OVER (
      PARTITION BY "expoPushToken"
      ORDER BY
        ("status" = 'Active') DESC,
        "lastSeenAt" DESC,
        "updatedAt" DESC,
        "createdAt" DESC,
        "id" DESC
    ) AS claim_rank
  FROM public."MobileDevice"
  WHERE "expoPushToken" IS NOT NULL
)
UPDATE public."MobileDevice" AS device
SET "expoPushToken" = NULL,
    "status" = 'Disabled',
    "updatedAt" = CURRENT_TIMESTAMP
FROM ranked
WHERE ranked."id" = device."id"
  AND ranked.claim_rank > 1;

DO $dedupe_guard$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public."MobileDevice"
    WHERE "expoPushToken" IS NOT NULL
    GROUP BY "expoPushToken"
    HAVING pg_catalog.count(*) > 1
  ) THEN
    RAISE EXCEPTION 'duplicate Expo token survived ownership reconciliation'
      USING ERRCODE = '23505';
  END IF;
END
$dedupe_guard$;

DROP INDEX public."MobileDevice_orgId_expoPushToken_key";
CREATE UNIQUE INDEX "MobileDevice_expoPushToken_key"
  ON public."MobileDevice"("expoPushToken")
  WHERE "expoPushToken" IS NOT NULL;

CREATE FUNCTION public.transfer_mobile_expo_push_token(
  input_org_id TEXT,
  input_expo_push_token TEXT,
  input_now TIMESTAMP WITHOUT TIME ZONE
)
RETURNS VOID
LANGUAGE plpgsql
STRICT
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
BEGIN
  -- Bind the privileged call to the same tenant context used by withOrg. The
  -- caller receives no row ids, org ids, counts, or other cross-tenant data.
  IF pg_catalog.current_setting('app.current_org', true)
       IS DISTINCT FROM input_org_id
  THEN
    RAISE EXCEPTION 'mobile token transfer organization context mismatch'
      USING ERRCODE = '42501';
  END IF;
  IF pg_catalog.char_length(input_expo_push_token) > 300
    OR input_expo_push_token
      !~ E'^(ExponentPushToken|ExpoPushToken)\\[[^]]+\\]$'
  THEN
    RAISE EXCEPTION 'invalid Expo push token'
      USING ERRCODE = '22023';
  END IF;

  -- Every claimant uses this one fixed global lock. Registration volume is
  -- tiny, and one lock also serializes cross-install token swaps without the
  -- A(T1->T2) / B(T2->T1) row-lock deadlock possible with per-token locks.
  -- Clearing the current claimant as well is intentional: the tenant-scoped
  -- upsert immediately reclaims it in the same transaction.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'mobile-expo-token-transfer',
      0
    )
  );
  UPDATE public."MobileDevice"
  SET "expoPushToken" = NULL,
      "status" = 'Disabled',
      "lastSeenAt" = input_now,
      "updatedAt" = input_now
  WHERE "expoPushToken" = input_expo_push_token;
END
$function$;

COMMENT ON FUNCTION public.transfer_mobile_expo_push_token(TEXT, TEXT, TIMESTAMP WITHOUT TIME ZONE)
  IS 'Exact-token ownership transfer for authenticated mobile registration; no global read capability.';

REVOKE ALL PRIVILEGES
  ON FUNCTION public.transfer_mobile_expo_push_token(TEXT, TEXT, TIMESTAMP WITHOUT TIME ZONE)
  FROM PUBLIC;

-- Shadow databases do not define rls_app. Production does, and receives only
-- EXECUTE on this exact-match primitive (never BYPASSRLS or table-wide bypass).
DO $grant$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rls_app'
  ) THEN
    EXECUTE
      'GRANT EXECUTE ON FUNCTION public.transfer_mobile_expo_push_token(TEXT, TEXT, TIMESTAMP WITHOUT TIME ZONE) TO rls_app';
  END IF;
END
$grant$;

COMMIT;
