-- P6 Phase 3/4 additive foundation. Compatibility triggers deliberately remain
-- active through this rollout so older Vercel instances can overlap safely.
-- A later migration retires them only after this governed writer has deployed
-- and drained; the split service refuses to run while the trigger is present.

BEGIN;

-- Canonical writers set this transaction-local marker before updating flat
-- compatibility mirrors. Old instances do not, so they continue to receive the
-- bridge. Recreating all four triggers is atomic with the capability marker below.
DROP TRIGGER p6_mirror_legacy_load_insert_before ON public."Load";
CREATE TRIGGER p6_mirror_legacy_load_insert_before
BEFORE INSERT ON public."Load"
FOR EACH ROW
WHEN (COALESCE(current_setting('app.p6_canonical_write', true), '') <> 'on')
EXECUTE FUNCTION public.p6_mirror_legacy_load();

DROP TRIGGER p6_mirror_legacy_load_update_before ON public."Load";
CREATE TRIGGER p6_mirror_legacy_load_update_before
BEFORE UPDATE OF
  "orderId", "loadNumber", "customerName", "customerId", origin, destination,
  "originAddress", "originContact", "originType", "destinationAddress",
  "destinationContact", "destinationType", "shipperAddress", "shipperContact",
  "pickupDate", "promisedDeliveryDate", dates, "carrierName", "carrierContact",
  "carrierMC", "paymentTerms", "paymentMethod", "additionalNotes",
  "specialInstructions", "sourceDocumentKey", "contentHash", "needsReview"
ON public."Load"
FOR EACH ROW
WHEN (COALESCE(current_setting('app.p6_canonical_write', true), '') <> 'on')
EXECUTE FUNCTION public.p6_mirror_legacy_load();

DROP TRIGGER p6_mirror_legacy_vehicles_insert_after ON public."Load";
CREATE TRIGGER p6_mirror_legacy_vehicles_insert_after
AFTER INSERT ON public."Load"
FOR EACH ROW
WHEN (COALESCE(current_setting('app.p6_canonical_write', true), '') <> 'on')
EXECUTE FUNCTION public.p6_mirror_legacy_vehicles();

DROP TRIGGER p6_mirror_legacy_vehicles_update_after ON public."Load";
CREATE TRIGGER p6_mirror_legacy_vehicles_update_after
AFTER UPDATE OF
  "orderId", "vehicleCount", "vehicleInfo", vin, "vehicleType", "vehicleColor",
  "vehicleWeight", "vehicleDimensions", "vehicleLotNumber", "needsReview"
ON public."Load"
FOR EACH ROW
WHEN (COALESCE(current_setting('app.p6_canonical_write', true), '') <> 'on')
EXECUTE FUNCTION public.p6_mirror_legacy_vehicles();

-- Once the deterministic source Load belongs to a shared Order, no old/generic
-- writer may treat its flat aliases as authoritative. Canonical writers opt out
-- with the transaction-local marker and update Order/Vehicle rows themselves.
CREATE FUNCTION public.p6_guard_shared_load_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_setting('app.p6_canonical_write', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF OLD."orderId" = public.p6_legacy_order_id(OLD.id)
     AND (SELECT COUNT(*) FROM public."Load" l
          WHERE l."orgId" = OLD."orgId" AND l."orderId" = OLD."orderId") > 1
     AND ROW(
       NEW."orderId", NEW."loadNumber", NEW."customerName", NEW."customerId",
       NEW.origin, NEW.destination, NEW."originAddress", NEW."originContact", NEW."originType",
       NEW."destinationAddress", NEW."destinationContact", NEW."destinationType",
       NEW."shipperAddress", NEW."shipperContact", NEW."promisedDeliveryDate", NEW.dates,
       NEW."carrierName", NEW."carrierContact", NEW."carrierMC", NEW."paymentTerms",
       NEW."paymentMethod", NEW."driverId", NEW."driverAssigned",
       NEW."additionalNotes", NEW."specialInstructions",
       NEW."sourceDocumentKey", NEW."contentHash", NEW."vehicleCount", NEW."vehicleInfo",
       NEW.vin, NEW."vehicleType", NEW."vehicleColor", NEW."vehicleWeight",
       NEW."vehicleDimensions", NEW."vehicleLotNumber", NEW."needsReview"
     ) IS DISTINCT FROM ROW(
       OLD."orderId", OLD."loadNumber", OLD."customerName", OLD."customerId",
       OLD.origin, OLD.destination, OLD."originAddress", OLD."originContact", OLD."originType",
       OLD."destinationAddress", OLD."destinationContact", OLD."destinationType",
       OLD."shipperAddress", OLD."shipperContact", OLD."promisedDeliveryDate", OLD.dates,
       OLD."carrierName", OLD."carrierContact", OLD."carrierMC", OLD."paymentTerms",
       OLD."paymentMethod", OLD."driverId", OLD."driverAssigned",
       OLD."additionalNotes", OLD."specialInstructions",
       OLD."sourceDocumentKey", OLD."contentHash", OLD."vehicleCount", OLD."vehicleInfo",
       OLD.vin, OLD."vehicleType", OLD."vehicleColor", OLD."vehicleWeight",
       OLD."vehicleDimensions", OLD."vehicleLotNumber", OLD."needsReview"
     ) THEN
    RAISE EXCEPTION 'P6 shared Order aliases require the canonical writer';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER p6_guard_shared_load_mutation_before
BEFORE UPDATE OF
  "orderId", "loadNumber", "customerName", "customerId", origin, destination,
  "originAddress", "originContact", "originType", "destinationAddress",
  "destinationContact", "destinationType", "shipperAddress", "shipperContact",
  "promisedDeliveryDate", dates, "carrierName", "carrierContact", "carrierMC",
  "paymentTerms", "paymentMethod", "driverId", "driverAssigned",
  "additionalNotes", "specialInstructions",
  "sourceDocumentKey", "contentHash", "vehicleCount", "vehicleInfo", vin,
  "vehicleType", "vehicleColor", "vehicleWeight", "vehicleDimensions",
  "vehicleLotNumber", "needsReview"
ON public."Load"
FOR EACH ROW EXECUTE FUNCTION public.p6_guard_shared_load_mutation();

ALTER TABLE public."Order"
  ADD COLUMN "allocationStatus" TEXT NOT NULL DEFAULT 'Draft',
  ADD CONSTRAINT "Order_allocationStatus_check"
    CHECK ("allocationStatus" IN ('Draft', 'Confirmed'));

ALTER TABLE public."LoadCompensation"
  DROP CONSTRAINT "LoadCompensation_allocationStatus_check",
  ALTER COLUMN "allocationStatus" SET DEFAULT 'Confirmed',
  ADD CONSTRAINT "LoadCompensation_allocationStatus_check"
    CHECK ("allocationStatus" IN ('Draft', 'Confirmed'));

-- Phase 2 parity was measured before this migration: every historical Order has
-- exactly one compensation whose allocation equals its Order gross.
UPDATE public."LoadCompensation" SET "allocationStatus" = 'Confirmed';
UPDATE public."Order" o
SET "allocationStatus" = CASE
  WHEN EXISTS (SELECT 1 FROM public."OrderFinancials" f WHERE f."orderId" = o.id)
    THEN 'Confirmed'
  ELSE 'Draft'
END;

-- Old application instances still write an explicit 'Draft' through the
-- temporary Financials mirror trigger. During the overlap window, promote that
-- compatibility-only value before constraints see it. The trigger is retired
-- together with the legacy writer after the governed app has drained.
CREATE FUNCTION public.p6_confirm_compatibility_compensation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_setting('app.p6_canonical_write', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF NEW."allocationStatus" = 'Draft' THEN
    NEW."allocationStatus" := 'Confirmed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER p6_confirm_compatibility_compensation_before
BEFORE INSERT OR UPDATE OF "allocationStatus" ON public."LoadCompensation"
FOR EACH ROW EXECUTE FUNCTION public.p6_confirm_compatibility_compensation();

-- Keep every existing AR/QBO/reconciliation writer safe during expansion. On a
-- one-Load Order the bridge mirrors both commercial and compensation money. Once
-- an Order is split, lifecycle fields still mirror to OrderFinancials, while any
-- attempt to edit legacy gross/driver/net money is rejected and reviewed Load
-- allocations remain untouched.
CREATE OR REPLACE FUNCTION public.p6_mirror_legacy_financials()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  parent_org_id TEXT;
  parent_order_id TEXT;
  parent_created_at TIMESTAMP(3);
  order_load_count INTEGER;
BEGIN
  SELECT l."orgId", l."orderId", l."createdAt"
    INTO parent_org_id, parent_order_id, parent_created_at
  FROM public."Load" l
  WHERE l.id = NEW."loadId";

  IF parent_order_id IS NULL
     OR parent_order_id <> public.p6_legacy_order_id(NEW."loadId") THEN
    RETURN NEW;
  END IF;
  IF parent_org_id <> NEW."orgId" THEN
    RAISE EXCEPTION 'P6 Financials org does not match its Load';
  END IF;

  SELECT COUNT(*) INTO order_load_count
  FROM public."Load" l
  WHERE l."orgId" = parent_org_id AND l."orderId" = parent_order_id;

  IF order_load_count > 1 THEN
    IF TG_OP = 'INSERT' THEN
      RAISE EXCEPTION 'P6 split Order cannot create a second legacy Financials row';
    END IF;
    IF ROW(NEW."grossRate", NEW."driverPay", NEW."netProfit") IS DISTINCT FROM
       ROW(OLD."grossRate", OLD."driverPay", OLD."netProfit") THEN
      RAISE EXCEPTION 'P6 split Order money must use reviewed Load allocations';
    END IF;
  END IF;

  INSERT INTO public."OrderFinancials" (
    id, "orgId", "orderId", "grossRate", "paidAmountCents", "invoiceStatus",
    "dueDate", "invoiceNumber", "invoicedAt", "sentAt", "paidDate",
    "paymentReference", "qboDocId", "qboStatus", "qboSyncedAt", "qboLastError",
    "qboAttempts", "qboNextAttemptAt", "createdAt", "updatedAt"
  ) VALUES (
    'p6of_' || NEW."loadId", NEW."orgId", parent_order_id, NEW."grossRate",
    NEW."paidAmountCents", NEW."invoiceStatus", NEW."dueDate", NEW."invoiceNumber",
    NEW."invoicedAt", NEW."sentAt", NEW."paidDate", NEW."paymentReference",
    NEW."qboDocId", NEW."qboStatus", NEW."qboSyncedAt", NEW."qboLastError",
    NEW."qboAttempts", NEW."qboNextAttemptAt", parent_created_at, CURRENT_TIMESTAMP
  )
  ON CONFLICT ("orderId") DO UPDATE SET
    "grossRate" = EXCLUDED."grossRate",
    "paidAmountCents" = EXCLUDED."paidAmountCents",
    "invoiceStatus" = EXCLUDED."invoiceStatus",
    "dueDate" = EXCLUDED."dueDate",
    "invoiceNumber" = EXCLUDED."invoiceNumber",
    "invoicedAt" = EXCLUDED."invoicedAt",
    "sentAt" = EXCLUDED."sentAt",
    "paidDate" = EXCLUDED."paidDate",
    "paymentReference" = EXCLUDED."paymentReference",
    "qboDocId" = EXCLUDED."qboDocId",
    "qboStatus" = EXCLUDED."qboStatus",
    "qboSyncedAt" = EXCLUDED."qboSyncedAt",
    "qboLastError" = EXCLUDED."qboLastError",
    "qboAttempts" = EXCLUDED."qboAttempts",
    "qboNextAttemptAt" = EXCLUDED."qboNextAttemptAt",
    "updatedAt" = CURRENT_TIMESTAMP;

  IF order_load_count = 1 THEN
    INSERT INTO public."LoadCompensation" (
      id, "orgId", "orderId", "loadId", "allocatedGrossCents", "driverPayCents",
      "netProfitCents", "allocationStatus", "createdAt", "updatedAt"
    ) VALUES (
      'p6lc_' || NEW."loadId", NEW."orgId", parent_order_id, NEW."loadId",
      NEW."grossRate", NEW."driverPay", NEW."netProfit", 'Draft',
      parent_created_at, CURRENT_TIMESTAMP
    )
    ON CONFLICT ("loadId") DO UPDATE SET
      "orderId" = EXCLUDED."orderId",
      "allocatedGrossCents" = EXCLUDED."allocatedGrossCents",
      "driverPayCents" = EXCLUDED."driverPayCents",
      "netProfitCents" = EXCLUDED."netProfitCents",
      "updatedAt" = CURRENT_TIMESTAMP;
  END IF;

  UPDATE public."Order"
  SET "allocationStatus" = 'Confirmed', "updatedAt" = CURRENT_TIMESTAMP
  WHERE id = parent_order_id AND "orgId" = parent_org_id;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.p6_assert_confirmed_order_allocation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  target_order_id TEXT;
  target_org_id TEXT;
  order_state TEXT;
  order_gross INTEGER;
  allocation_sum BIGINT;
  load_count INTEGER;
  confirmed_count INTEGER;
BEGIN
  IF TG_NARGS > 0 AND TG_ARGV[0] = 'old' THEN
    target_order_id := OLD."orderId";
    target_org_id := OLD."orgId";
  ELSIF TG_TABLE_NAME = 'Order' THEN
    IF TG_OP = 'DELETE' THEN
      target_order_id := OLD.id;
      target_org_id := OLD."orgId";
    ELSE
      target_order_id := NEW.id;
      target_org_id := NEW."orgId";
    END IF;
  ELSE
    IF TG_OP = 'DELETE' THEN
      target_order_id := OLD."orderId";
      target_org_id := OLD."orgId";
    ELSE
      target_order_id := NEW."orderId";
      target_org_id := NEW."orgId";
    END IF;
  END IF;

  SELECT o."allocationStatus", f."grossRate"
    INTO order_state, order_gross
  FROM public."Order" o
  LEFT JOIN public."OrderFinancials" f
    ON f."orgId" = o."orgId" AND f."orderId" = o.id
  WHERE o."orgId" = target_org_id AND o.id = target_order_id;

  IF order_state IS DISTINCT FROM 'Confirmed' THEN
    RETURN NULL;
  END IF;
  IF order_gross IS NULL THEN
    RAISE EXCEPTION 'P6 confirmed Order is missing OrderFinancials';
  END IF;

  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE c."allocationStatus" = 'Confirmed'),
    COALESCE(SUM(c."allocatedGrossCents"), 0)
  INTO load_count, confirmed_count, allocation_sum
  FROM public."Load" l
  LEFT JOIN public."LoadCompensation" c
    ON c."orgId" = l."orgId" AND c."orderId" = l."orderId" AND c."loadId" = l.id
  WHERE l."orgId" = target_org_id AND l."orderId" = target_order_id;

  IF load_count = 0
     OR confirmed_count <> load_count
     OR allocation_sum <> order_gross THEN
    RAISE EXCEPTION 'P6 confirmed Order allocation does not conserve exact cents';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER p6_order_allocation_order_check
AFTER INSERT OR UPDATE OF "allocationStatus" ON public."Order"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.p6_assert_confirmed_order_allocation();

CREATE CONSTRAINT TRIGGER p6_order_allocation_financials_check
AFTER INSERT OR UPDATE OF "grossRate", "orderId", "orgId" OR DELETE ON public."OrderFinancials"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.p6_assert_confirmed_order_allocation();

CREATE CONSTRAINT TRIGGER p6_order_allocation_old_financials_check
AFTER UPDATE OF "orderId", "orgId" ON public."OrderFinancials"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.p6_assert_confirmed_order_allocation('old');

CREATE CONSTRAINT TRIGGER p6_order_allocation_compensation_check
AFTER INSERT OR UPDATE OR DELETE ON public."LoadCompensation"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.p6_assert_confirmed_order_allocation();

CREATE CONSTRAINT TRIGGER p6_order_allocation_old_compensation_check
AFTER UPDATE OF "orderId", "orgId" ON public."LoadCompensation"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.p6_assert_confirmed_order_allocation('old');

CREATE CONSTRAINT TRIGGER p6_order_allocation_load_check
AFTER INSERT OR UPDATE OF "orderId" OR DELETE ON public."Load"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.p6_assert_confirmed_order_allocation();

CREATE CONSTRAINT TRIGGER p6_order_allocation_old_load_check
AFTER UPDATE OF "orderId" ON public."Load"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.p6_assert_confirmed_order_allocation('old');

-- Queue every promoted historical Order through the actual deferred invariant,
-- then force evaluation inside this migration transaction.
UPDATE public."Order"
SET "allocationStatus" = "allocationStatus"
WHERE "allocationStatus" = 'Confirmed';
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

-- Vehicle-grain legal evidence. Nullable vehicleId preserves genuinely
-- ambiguous legacy multi-car BOLs; unambiguous single-car rows are linked.
ALTER TABLE public."LoadInspection"
  ADD COLUMN "orderId" TEXT,
  ADD COLUMN "vehicleId" TEXT,
  ADD CONSTRAINT "LoadInspection_vehicle_requires_order_check"
    CHECK ("vehicleId" IS NULL OR "orderId" IS NOT NULL);

UPDATE public."LoadInspection" i
SET "orderId" = l."orderId"
FROM public."Load" l
WHERE l.id = i."loadId" AND l."orgId" = i."orgId";

UPDATE public."LoadInspection" i
SET "vehicleId" = one_vehicle.id
FROM (
  SELECT v."orgId", v."orderId", v."assignedLoadId", MIN(v.id) AS id
  FROM public."Vehicle" v
  WHERE v."voidedAt" IS NULL AND v."assignedLoadId" IS NOT NULL
  GROUP BY v."orgId", v."orderId", v."assignedLoadId"
  HAVING COUNT(*) = 1
) one_vehicle
WHERE i."orgId" = one_vehicle."orgId"
  AND i."orderId" = one_vehicle."orderId"
  AND i."loadId" = one_vehicle."assignedLoadId";

CREATE UNIQUE INDEX "Vehicle_orgId_orderId_assignedLoadId_id_key"
  ON public."Vehicle"("orgId", "orderId", "assignedLoadId", id);

ALTER TABLE public."LoadInspection"
  DROP CONSTRAINT "LoadInspection_loadId_fkey",
  ADD CONSTRAINT "LoadInspection_loadId_fkey"
    FOREIGN KEY ("loadId") REFERENCES public."Load"(id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "LoadInspection_orgId_orderId_loadId_fkey"
    FOREIGN KEY ("orgId", "orderId", "loadId")
    REFERENCES public."Load"("orgId", "orderId", id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "LoadInspection_vehicle_assignment_fkey"
    FOREIGN KEY ("orgId", "orderId", "loadId", "vehicleId")
    REFERENCES public."Vehicle"("orgId", "orderId", "assignedLoadId", id)
    ON DELETE RESTRICT ON UPDATE CASCADE;

DROP INDEX public."LoadInspection_active_load_key";
CREATE UNIQUE INDEX "LoadInspection_active_vehicle_key"
  ON public."LoadInspection"("orgId", "vehicleId")
  WHERE status <> 'Voided' AND "vehicleId" IS NOT NULL;
CREATE UNIQUE INDEX "LoadInspection_active_legacy_load_key"
  ON public."LoadInspection"("orgId", "loadId")
  WHERE status <> 'Voided' AND "vehicleId" IS NULL;
CREATE INDEX "LoadInspection_orgId_vehicleId_idx"
  ON public."LoadInspection"("orgId", "vehicleId");

-- A legacy Load-level inspection is mutually exclusive with every active
-- Vehicle inspection for that Load. Advisory locking closes the concurrent
-- null-vs-non-null race that separate partial unique indexes cannot prevent.
CREATE FUNCTION public.p6_assert_inspection_grain_exclusive()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = 'Voided' THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(
    hashtextextended(NEW."orgId" || ':' || NEW."loadId", 0)
  );
  IF NEW."vehicleId" IS NULL THEN
    IF EXISTS (
      SELECT 1 FROM public."LoadInspection" i
      WHERE i."orgId" = NEW."orgId" AND i."loadId" = NEW."loadId"
        AND i.id <> NEW.id AND i.status <> 'Voided' AND i."vehicleId" IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'P6 legacy Load inspection conflicts with Vehicle inspection';
    END IF;
  ELSIF EXISTS (
    SELECT 1 FROM public."LoadInspection" i
    WHERE i."orgId" = NEW."orgId" AND i."loadId" = NEW."loadId"
      AND i.id <> NEW.id AND i.status <> 'Voided' AND i."vehicleId" IS NULL
  ) THEN
    RAISE EXCEPTION 'P6 Vehicle inspection conflicts with legacy Load inspection';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER p6_inspection_grain_exclusive_before
BEFORE INSERT OR UPDATE OF "orgId", "loadId", "vehicleId", status
ON public."LoadInspection"
FOR EACH ROW EXECUTE FUNCTION public.p6_assert_inspection_grain_exclusive();

COMMIT;
