-- P6 Phase B: enable reviewed canonical mutations only after the compatibility-
-- safe application build is live. Refuse to expose the capability markers if
-- any bridge, money invariant, or inspection-grain guard is missing.

BEGIN;

DO $$
DECLARE
  required_trigger_count INTEGER;
BEGIN
  SELECT COUNT(DISTINCT tgname)
    INTO required_trigger_count
  FROM pg_trigger
  WHERE NOT tgisinternal
    AND tgname IN (
      'p6_mirror_legacy_load_insert_before',
      'p6_mirror_legacy_load_update_before',
      'p6_mirror_legacy_vehicles_insert_after',
      'p6_mirror_legacy_vehicles_update_after',
      'p6_mirror_legacy_financials_after',
      'p6_guard_shared_load_mutation_before',
      'p6_confirm_compatibility_compensation_before',
      'p6_order_allocation_order_check',
      'p6_order_allocation_financials_check',
      'p6_order_allocation_old_financials_check',
      'p6_order_allocation_compensation_check',
      'p6_order_allocation_old_compensation_check',
      'p6_order_allocation_load_check',
      'p6_order_allocation_old_load_check',
      'p6_inspection_grain_exclusive_before'
    );

  IF required_trigger_count <> 15 THEN
    RAISE EXCEPTION
      'P6 capability preflight failed: expected 15 required triggers, found %',
      required_trigger_count;
  END IF;

  IF to_regprocedure('public.p6_mirror_legacy_financials()') IS NULL
     OR to_regprocedure('public.p6_guard_shared_load_mutation()') IS NULL
     OR to_regprocedure('public.p6_confirm_compatibility_compensation()') IS NULL
     OR to_regprocedure('public.p6_assert_confirmed_order_allocation()') IS NULL
     OR to_regprocedure('public.p6_assert_inspection_grain_exclusive()') IS NULL THEN
    RAISE EXCEPTION 'P6 capability preflight failed: required guard function missing';
  END IF;
END;
$$;

CREATE FUNCTION public.p6_split_capability()
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$ SELECT 1 $$;

COMMENT ON FUNCTION public.p6_split_capability() IS 'bridge-aware-v1';

CREATE FUNCTION public.p6_vehicle_mutation_capability()
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$ SELECT 1 $$;

COMMENT ON FUNCTION public.p6_vehicle_mutation_capability() IS 'vehicle-mutation-v1';

CREATE FUNCTION public.p6_vehicle_inspection_capability()
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$ SELECT 1 $$;

COMMENT ON FUNCTION public.p6_vehicle_inspection_capability() IS 'vehicle-inspection-v1';

COMMIT;
