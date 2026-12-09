-- P6 Phase 2a — temporary legacy compatibility writer.
--
-- This closes the rolling-deployment gap before any backfill: every legacy Load
-- insert/update through web, Telegram, or an old instance mirrors into the P6
-- structures in the SAME transaction. Explicit future Orders use non-derived IDs
-- and are intentionally ignored. Remove these triggers before enabling child-only
-- Vehicle edits or split Orders; until then legacy flat fields remain authoritative.

BEGIN;

CREATE FUNCTION public.p6_legacy_order_id(load_id TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
STRICT
PARALLEL SAFE
AS $$ SELECT 'p6o_' || load_id $$;

CREATE FUNCTION public.p6_mirror_legacy_load()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  canonical_order_id TEXT := public.p6_legacy_order_id(NEW.id);
  has_vehicle_detail BOOLEAN;
  canonical_vin TEXT;
  vehicle_review BOOLEAN;
BEGIN
  IF NEW."vehicleCount" < 1 OR NEW."vehicleCount" > 12 THEN
    RAISE EXCEPTION 'P6 legacy vehicleCount must be between 1 and 12';
  END IF;

  IF NEW."orderId" IS NULL THEN
    NEW."orderId" := canonical_order_id;
  END IF;

  -- A non-derived Order is governed by the explicit P6 writer, never this bridge.
  IF NEW."orderId" <> canonical_order_id THEN
    RETURN NEW;
  END IF;

  has_vehicle_detail := COALESCE(
    NULLIF(BTRIM(NEW."vehicleInfo"), ''),
    NULLIF(BTRIM(NEW.vin), ''),
    NULLIF(BTRIM(NEW."vehicleType"), ''),
    NULLIF(BTRIM(NEW."vehicleColor"), ''),
    NULLIF(BTRIM(NEW."vehicleWeight"), ''),
    NULLIF(BTRIM(NEW."vehicleDimensions"), ''),
    NULLIF(BTRIM(NEW."vehicleLotNumber"), '')
  ) IS NOT NULL;
  canonical_vin := CASE
    WHEN NULLIF(BTRIM(NEW.vin), '') IS NOT NULL
      AND UPPER(BTRIM(NEW.vin)) ~ '^[A-HJ-NPR-Z0-9]{17}$'
    THEN UPPER(BTRIM(NEW.vin))
    ELSE NULL
  END;
  vehicle_review := NEW."needsReview"
    OR NOT has_vehicle_detail
    OR (NULLIF(BTRIM(NEW.vin), '') IS NOT NULL AND canonical_vin IS NULL)
    OR NEW."vehicleCount" > 1;

  INSERT INTO public."Order" (
    id, "orgId", "externalOrderId", "customerName", "customerId",
    origin, destination, "originAddress", "originContact", "originType",
    "destinationAddress", "destinationContact", "destinationType",
    "shipperAddress", "shipperContact", "scheduledPickupDate",
    "promisedDeliveryDate", dates, "carrierName", "carrierContact", "carrierMC",
    "paymentTerms", "paymentMethod", "additionalNotes", "specialInstructions",
    "sourceDocumentKey", "contentHash", "needsReview", "createdAt", "updatedAt"
  ) VALUES (
    canonical_order_id, NEW."orgId", NEW."loadNumber", NEW."customerName", NEW."customerId",
    NEW.origin, NEW.destination, NEW."originAddress", NEW."originContact", NEW."originType",
    NEW."destinationAddress", NEW."destinationContact", NEW."destinationType",
    NEW."shipperAddress", NEW."shipperContact", NEW."pickupDate",
    NEW."promisedDeliveryDate", NEW.dates, NEW."carrierName", NEW."carrierContact", NEW."carrierMC",
    NEW."paymentTerms", NEW."paymentMethod", NEW."additionalNotes", NEW."specialInstructions",
    NEW."sourceDocumentKey", NEW."contentHash", vehicle_review, NEW."createdAt", NEW."updatedAt"
  )
  ON CONFLICT (id) DO UPDATE SET
    "externalOrderId" = EXCLUDED."externalOrderId",
    "customerName" = EXCLUDED."customerName",
    "customerId" = EXCLUDED."customerId",
    origin = EXCLUDED.origin,
    destination = EXCLUDED.destination,
    "originAddress" = EXCLUDED."originAddress",
    "originContact" = EXCLUDED."originContact",
    "originType" = EXCLUDED."originType",
    "destinationAddress" = EXCLUDED."destinationAddress",
    "destinationContact" = EXCLUDED."destinationContact",
    "destinationType" = EXCLUDED."destinationType",
    "shipperAddress" = EXCLUDED."shipperAddress",
    "shipperContact" = EXCLUDED."shipperContact",
    "scheduledPickupDate" = EXCLUDED."scheduledPickupDate",
    "promisedDeliveryDate" = EXCLUDED."promisedDeliveryDate",
    dates = EXCLUDED.dates,
    "carrierName" = EXCLUDED."carrierName",
    "carrierContact" = EXCLUDED."carrierContact",
    "carrierMC" = EXCLUDED."carrierMC",
    "paymentTerms" = EXCLUDED."paymentTerms",
    "paymentMethod" = EXCLUDED."paymentMethod",
    "additionalNotes" = EXCLUDED."additionalNotes",
    "specialInstructions" = EXCLUDED."specialInstructions",
    "sourceDocumentKey" = EXCLUDED."sourceDocumentKey",
    "contentHash" = EXCLUDED."contentHash",
    "needsReview" = EXCLUDED."needsReview",
    "updatedAt" = EXCLUDED."updatedAt"
  WHERE ROW(
    "Order"."externalOrderId", "Order"."customerName", "Order"."customerId",
    "Order".origin, "Order".destination, "Order"."originAddress",
    "Order"."originContact", "Order"."originType", "Order"."destinationAddress",
    "Order"."destinationContact", "Order"."destinationType", "Order"."shipperAddress",
    "Order"."shipperContact", "Order"."scheduledPickupDate",
    "Order"."promisedDeliveryDate", "Order".dates, "Order"."carrierName",
    "Order"."carrierContact", "Order"."carrierMC", "Order"."paymentTerms",
    "Order"."paymentMethod", "Order"."additionalNotes", "Order"."specialInstructions",
    "Order"."sourceDocumentKey", "Order"."contentHash", "Order"."needsReview"
  ) IS DISTINCT FROM ROW(
    EXCLUDED."externalOrderId", EXCLUDED."customerName", EXCLUDED."customerId",
    EXCLUDED.origin, EXCLUDED.destination, EXCLUDED."originAddress",
    EXCLUDED."originContact", EXCLUDED."originType", EXCLUDED."destinationAddress",
    EXCLUDED."destinationContact", EXCLUDED."destinationType", EXCLUDED."shipperAddress",
    EXCLUDED."shipperContact", EXCLUDED."scheduledPickupDate",
    EXCLUDED."promisedDeliveryDate", EXCLUDED.dates, EXCLUDED."carrierName",
    EXCLUDED."carrierContact", EXCLUDED."carrierMC", EXCLUDED."paymentTerms",
    EXCLUDED."paymentMethod", EXCLUDED."additionalNotes", EXCLUDED."specialInstructions",
    EXCLUDED."sourceDocumentKey", EXCLUDED."contentHash", EXCLUDED."needsReview"
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER p6_mirror_legacy_load_insert_before
BEFORE INSERT ON public."Load"
FOR EACH ROW
EXECUTE FUNCTION public.p6_mirror_legacy_load();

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
EXECUTE FUNCTION public.p6_mirror_legacy_load();

CREATE FUNCTION public.p6_mirror_legacy_vehicles()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  canonical_order_id TEXT := public.p6_legacy_order_id(NEW.id);
  has_vehicle_detail BOOLEAN;
  canonical_vin TEXT;
  first_source TEXT;
  first_review BOOLEAN;
  position_number INTEGER;
BEGIN
  IF NEW."orderId" <> canonical_order_id THEN
    RETURN NEW;
  END IF;

  has_vehicle_detail := COALESCE(
    NULLIF(BTRIM(NEW."vehicleInfo"), ''),
    NULLIF(BTRIM(NEW.vin), ''),
    NULLIF(BTRIM(NEW."vehicleType"), ''),
    NULLIF(BTRIM(NEW."vehicleColor"), ''),
    NULLIF(BTRIM(NEW."vehicleWeight"), ''),
    NULLIF(BTRIM(NEW."vehicleDimensions"), ''),
    NULLIF(BTRIM(NEW."vehicleLotNumber"), '')
  ) IS NOT NULL;
  canonical_vin := CASE
    WHEN NULLIF(BTRIM(NEW.vin), '') IS NOT NULL
      AND UPPER(BTRIM(NEW.vin)) ~ '^[A-HJ-NPR-Z0-9]{17}$'
    THEN UPPER(BTRIM(NEW.vin))
    ELSE NULL
  END;
  first_source := CASE WHEN has_vehicle_detail THEN 'legacy-flat' ELSE 'legacy-count-placeholder' END;
  first_review := NEW."needsReview"
    OR NOT has_vehicle_detail
    OR (NULLIF(BTRIM(NEW.vin), '') IS NOT NULL AND canonical_vin IS NULL);

  INSERT INTO public."Vehicle" (
    id, "orgId", "orderId", "assignedLoadId", position, "vehicleInfo",
    "rawVin", "normalizedVin", "vehicleType", "vehicleColor", "vehicleWeight",
    "vehicleDimensions", "vehicleLotNumber", source, "needsReview", "createdAt", "updatedAt"
  ) VALUES (
    'p6v_' || NEW.id || '_1', NEW."orgId", canonical_order_id, NEW.id, 1,
    NEW."vehicleInfo", NEW.vin, canonical_vin, NEW."vehicleType", NEW."vehicleColor",
    NEW."vehicleWeight", NEW."vehicleDimensions", NEW."vehicleLotNumber",
    first_source, first_review, NEW."createdAt", NEW."updatedAt"
  )
  ON CONFLICT (id) DO UPDATE SET
    "assignedLoadId" = EXCLUDED."assignedLoadId",
    "vehicleInfo" = EXCLUDED."vehicleInfo",
    "rawVin" = EXCLUDED."rawVin",
    "normalizedVin" = EXCLUDED."normalizedVin",
    "vehicleType" = EXCLUDED."vehicleType",
    "vehicleColor" = EXCLUDED."vehicleColor",
    "vehicleWeight" = EXCLUDED."vehicleWeight",
    "vehicleDimensions" = EXCLUDED."vehicleDimensions",
    "vehicleLotNumber" = EXCLUDED."vehicleLotNumber",
    source = EXCLUDED.source,
    "needsReview" = EXCLUDED."needsReview",
    "updatedAt" = EXCLUDED."updatedAt"
  WHERE ROW(
    "Vehicle"."assignedLoadId", "Vehicle"."vehicleInfo", "Vehicle"."rawVin",
    "Vehicle"."normalizedVin", "Vehicle"."vehicleType", "Vehicle"."vehicleColor",
    "Vehicle"."vehicleWeight", "Vehicle"."vehicleDimensions",
    "Vehicle"."vehicleLotNumber", "Vehicle".source, "Vehicle"."needsReview"
  ) IS DISTINCT FROM ROW(
    EXCLUDED."assignedLoadId", EXCLUDED."vehicleInfo", EXCLUDED."rawVin",
    EXCLUDED."normalizedVin", EXCLUDED."vehicleType", EXCLUDED."vehicleColor",
    EXCLUDED."vehicleWeight", EXCLUDED."vehicleDimensions",
    EXCLUDED."vehicleLotNumber", EXCLUDED.source, EXCLUDED."needsReview"
  );

  IF NEW."vehicleCount" > 1 THEN
    FOR position_number IN 2..NEW."vehicleCount" LOOP
      IF EXISTS (
        SELECT 1
        FROM public."Vehicle" v
        WHERE v.id = 'p6v_' || NEW.id || '_' || position_number
          AND (
            v."orgId" <> NEW."orgId"
            OR v."orderId" <> canonical_order_id
            OR v."assignedLoadId" IS DISTINCT FROM NEW.id
            OR v.position <> position_number
            OR v.source <> 'legacy-count-placeholder'
            OR NOT v."needsReview"
            OR v."voidedAt" IS NOT NULL
            OR COALESCE(
              NULLIF(BTRIM(v."vehicleInfo"), ''), NULLIF(BTRIM(v."rawVin"), ''),
              NULLIF(BTRIM(v."vehicleType"), ''), NULLIF(BTRIM(v."vehicleColor"), ''),
              NULLIF(BTRIM(v."vehicleWeight"), ''), NULLIF(BTRIM(v."vehicleDimensions"), ''),
              NULLIF(BTRIM(v."vehicleLotNumber"), '')
            ) IS NOT NULL
          )
      ) THEN
        RAISE EXCEPTION 'P6 placeholder drift at position %', position_number;
      END IF;

      INSERT INTO public."Vehicle" (
        id, "orgId", "orderId", "assignedLoadId", position, source,
        "needsReview", "createdAt", "updatedAt"
      ) VALUES (
        'p6v_' || NEW.id || '_' || position_number,
        NEW."orgId", canonical_order_id, NEW.id, position_number,
        'legacy-count-placeholder', true, NEW."createdAt", NEW."updatedAt"
      )
      ON CONFLICT (id) DO NOTHING;
    END LOOP;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public."Vehicle" v
    WHERE v."orgId" = NEW."orgId"
      AND v."orderId" = canonical_order_id
      AND v."voidedAt" IS NULL
      AND v.position > NEW."vehicleCount"
      AND (
        v.source <> 'legacy-count-placeholder'
        OR COALESCE(
          NULLIF(BTRIM(v."vehicleInfo"), ''), NULLIF(BTRIM(v."rawVin"), ''),
          NULLIF(BTRIM(v."vehicleType"), ''), NULLIF(BTRIM(v."vehicleColor"), ''),
          NULLIF(BTRIM(v."vehicleWeight"), ''), NULLIF(BTRIM(v."vehicleDimensions"), ''),
          NULLIF(BTRIM(v."vehicleLotNumber"), '')
        ) IS NOT NULL
      )
  ) THEN
    RAISE EXCEPTION 'P6 cannot shrink vehicleCount across a non-placeholder Vehicle';
  END IF;

  DELETE FROM public."Vehicle" v
  WHERE v."orgId" = NEW."orgId"
    AND v."orderId" = canonical_order_id
    AND v."voidedAt" IS NULL
    AND v.position > NEW."vehicleCount"
    AND v.source = 'legacy-count-placeholder';

  RETURN NEW;
END;
$$;

CREATE TRIGGER p6_mirror_legacy_vehicles_insert_after
AFTER INSERT ON public."Load"
FOR EACH ROW
EXECUTE FUNCTION public.p6_mirror_legacy_vehicles();

CREATE TRIGGER p6_mirror_legacy_vehicles_update_after
AFTER UPDATE OF
  "orderId", "vehicleCount", "vehicleInfo", vin, "vehicleType", "vehicleColor",
  "vehicleWeight", "vehicleDimensions", "vehicleLotNumber", "needsReview"
ON public."Load"
FOR EACH ROW
EXECUTE FUNCTION public.p6_mirror_legacy_vehicles();

CREATE FUNCTION public.p6_mirror_legacy_financials()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  parent_org_id TEXT;
  parent_order_id TEXT;
  parent_created_at TIMESTAMP(3);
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
    "updatedAt" = CURRENT_TIMESTAMP
  WHERE ROW(
    "OrderFinancials"."grossRate", "OrderFinancials"."paidAmountCents",
    "OrderFinancials"."invoiceStatus", "OrderFinancials"."dueDate",
    "OrderFinancials"."invoiceNumber", "OrderFinancials"."invoicedAt",
    "OrderFinancials"."sentAt", "OrderFinancials"."paidDate",
    "OrderFinancials"."paymentReference", "OrderFinancials"."qboDocId",
    "OrderFinancials"."qboStatus", "OrderFinancials"."qboSyncedAt",
    "OrderFinancials"."qboLastError", "OrderFinancials"."qboAttempts",
    "OrderFinancials"."qboNextAttemptAt"
  ) IS DISTINCT FROM ROW(
    EXCLUDED."grossRate", EXCLUDED."paidAmountCents", EXCLUDED."invoiceStatus",
    EXCLUDED."dueDate", EXCLUDED."invoiceNumber", EXCLUDED."invoicedAt",
    EXCLUDED."sentAt", EXCLUDED."paidDate", EXCLUDED."paymentReference",
    EXCLUDED."qboDocId", EXCLUDED."qboStatus", EXCLUDED."qboSyncedAt",
    EXCLUDED."qboLastError", EXCLUDED."qboAttempts", EXCLUDED."qboNextAttemptAt"
  );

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
    "updatedAt" = CURRENT_TIMESTAMP
  WHERE ROW(
    "LoadCompensation"."orderId", "LoadCompensation"."allocatedGrossCents",
    "LoadCompensation"."driverPayCents", "LoadCompensation"."netProfitCents"
  ) IS DISTINCT FROM ROW(
    EXCLUDED."orderId", EXCLUDED."allocatedGrossCents",
    EXCLUDED."driverPayCents", EXCLUDED."netProfitCents"
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER p6_mirror_legacy_financials_after
AFTER INSERT OR UPDATE ON public."Financials"
FOR EACH ROW
EXECUTE FUNCTION public.p6_mirror_legacy_financials();

CREATE FUNCTION public.p6_reject_unmirrored_financial_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public."OrderFinancials" WHERE "orderId" = public.p6_legacy_order_id(OLD."loadId"))
     OR EXISTS (SELECT 1 FROM public."LoadCompensation" WHERE "loadId" = OLD."loadId") THEN
    RAISE EXCEPTION 'P6 normalized money must be removed by the governed draft cleanup';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER p6_reject_unmirrored_financial_delete_before
BEFORE DELETE ON public."Financials"
FOR EACH ROW
EXECUTE FUNCTION public.p6_reject_unmirrored_financial_delete();

COMMIT;
