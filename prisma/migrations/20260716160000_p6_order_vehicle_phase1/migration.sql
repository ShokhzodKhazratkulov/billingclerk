-- P6 Phase 1 — additive Order / Vehicle expansion only.
--
-- Safety contract:
--   * existing Load/Financials readers and writers remain valid;
--   * Load.orderId is nullable and no historical rows are copied here;
--   * the compatibility writer must deploy before the separate catch-up backfill;
--   * every new tenant table receives ENABLE + FORCE RLS and tenant_isolation;
--   * composite FKs enforce same-org and, for Vehicle assignment, same-Order links.

BEGIN;

-- Existing parent identities required by same-tenant composite foreign keys.
CREATE UNIQUE INDEX "Customer_orgId_id_key" ON public."Customer"("orgId", "id");
CREATE UNIQUE INDEX "Load_orgId_id_key" ON public."Load"("orgId", "id");

-- Nullable compatibility link. Existing Load rows remain valid and untouched.
ALTER TABLE public."Load"
  ADD COLUMN "orderId" TEXT,
  ADD COLUMN "splitSequence" INTEGER NOT NULL DEFAULT 1,
  ADD CONSTRAINT "Load_splitSequence_check" CHECK ("splitSequence" >= 1);

CREATE UNIQUE INDEX "Load_orgId_orderId_id_key"
  ON public."Load"("orgId", "orderId", "id");
CREATE UNIQUE INDEX "Load_orgId_orderId_splitSequence_active_key"
  ON public."Load"("orgId", "orderId", "splitSequence")
  WHERE "orderId" IS NOT NULL;
CREATE INDEX "Load_orgId_orderId_idx" ON public."Load"("orgId", "orderId");

-- Commercial aggregate. Flat Load columns stay in place throughout expansion.
CREATE TABLE public."Order" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "externalOrderId" TEXT,
  "customerName" TEXT NOT NULL,
  "customerId" TEXT,
  "origin" TEXT NOT NULL,
  "destination" TEXT NOT NULL,
  "originAddress" TEXT,
  "originContact" TEXT,
  "originType" TEXT,
  "destinationAddress" TEXT,
  "destinationContact" TEXT,
  "destinationType" TEXT,
  "shipperAddress" TEXT,
  "shipperContact" TEXT,
  "scheduledPickupDate" TIMESTAMP(3),
  "promisedDeliveryDate" TIMESTAMP(3),
  "dates" TEXT,
  "carrierName" TEXT,
  "carrierContact" TEXT,
  "carrierMC" TEXT,
  "paymentTerms" TEXT,
  "paymentMethod" TEXT NOT NULL DEFAULT 'BILL',
  "additionalNotes" TEXT,
  "specialInstructions" TEXT,
  "sourceDocumentKey" TEXT,
  "contentHash" TEXT,
  "needsReview" BOOLEAN NOT NULL DEFAULT false,
  "voidedAt" TIMESTAMP(3),
  "voidReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "Order_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Order_void_reason_check" CHECK (
    ("voidedAt" IS NULL AND "voidReason" IS NULL)
    OR ("voidedAt" IS NOT NULL AND NULLIF(BTRIM("voidReason"), '') IS NOT NULL)
  )
);

CREATE UNIQUE INDEX "Order_orgId_id_key" ON public."Order"("orgId", "id");
CREATE UNIQUE INDEX "Order_orgId_contentHash_key" ON public."Order"("orgId", "contentHash");
CREATE UNIQUE INDEX "Order_orgId_externalOrderId_active_key"
  ON public."Order"("orgId", "externalOrderId")
  WHERE "externalOrderId" IS NOT NULL AND "voidedAt" IS NULL;
CREATE INDEX "Order_orgId_externalOrderId_idx" ON public."Order"("orgId", "externalOrderId");
CREATE INDEX "Order_orgId_customerId_idx" ON public."Order"("orgId", "customerId");
CREATE INDEX "Order_orgId_createdAt_idx" ON public."Order"("orgId", "createdAt");

ALTER TABLE public."Order"
  ADD CONSTRAINT "Order_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "Order_orgId_customerId_fkey"
    FOREIGN KEY ("orgId", "customerId") REFERENCES public."Customer"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public."Load"
  ADD CONSTRAINT "Load_orgId_orderId_fkey"
    FOREIGN KEY ("orgId", "orderId") REFERENCES public."Order"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- Vehicle identity and cargo. Assignment is nullable during planning but, when
-- present, the three-column FK proves org + Order + Load all agree.
CREATE TABLE public."Vehicle" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "assignedLoadId" TEXT,
  "position" INTEGER NOT NULL,
  "vehicleInfo" TEXT,
  "rawVin" TEXT,
  "normalizedVin" TEXT,
  "vehicleType" TEXT,
  "vehicleColor" TEXT,
  "vehicleWeight" TEXT,
  "vehicleDimensions" TEXT,
  "vehicleLotNumber" TEXT,
  "source" TEXT NOT NULL,
  "needsReview" BOOLEAN NOT NULL DEFAULT false,
  "voidedAt" TIMESTAMP(3),
  "voidReason" TEXT,
  "supersededByVehicleId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "Vehicle_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Vehicle_position_check" CHECK ("position" BETWEEN 1 AND 12),
  CONSTRAINT "Vehicle_normalizedVin_check" CHECK (
    "normalizedVin" IS NULL
    OR (
      "rawVin" IS NOT NULL
      AND "normalizedVin" = UPPER(BTRIM("rawVin"))
      AND "normalizedVin" ~ '^[A-HJ-NPR-Z0-9]{17}$'
    )
  ),
  CONSTRAINT "Vehicle_void_reason_check" CHECK (
    ("voidedAt" IS NULL AND "voidReason" IS NULL)
    OR ("voidedAt" IS NOT NULL AND NULLIF(BTRIM("voidReason"), '') IS NOT NULL)
  ),
  CONSTRAINT "Vehicle_not_self_superseded_check" CHECK (
    "supersededByVehicleId" IS NULL OR "supersededByVehicleId" <> "id"
  )
);

CREATE UNIQUE INDEX "Vehicle_orgId_orderId_id_key"
  ON public."Vehicle"("orgId", "orderId", "id");
CREATE UNIQUE INDEX "Vehicle_orgId_orderId_position_active_key"
  ON public."Vehicle"("orgId", "orderId", "position")
  WHERE "voidedAt" IS NULL;
CREATE UNIQUE INDEX "Vehicle_orgId_orderId_normalizedVin_active_key"
  ON public."Vehicle"("orgId", "orderId", "normalizedVin")
  WHERE "voidedAt" IS NULL AND "normalizedVin" IS NOT NULL;
CREATE INDEX "Vehicle_orgId_orderId_idx" ON public."Vehicle"("orgId", "orderId");
CREATE INDEX "Vehicle_orgId_assignedLoadId_idx" ON public."Vehicle"("orgId", "assignedLoadId");
CREATE INDEX "Vehicle_orgId_normalizedVin_idx" ON public."Vehicle"("orgId", "normalizedVin");
CREATE INDEX "Vehicle_orgId_supersededByVehicleId_idx"
  ON public."Vehicle"("orgId", "supersededByVehicleId");

ALTER TABLE public."Vehicle"
  ADD CONSTRAINT "Vehicle_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "Vehicle_orgId_orderId_fkey"
    FOREIGN KEY ("orgId", "orderId") REFERENCES public."Order"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "Vehicle_orgId_orderId_assignedLoadId_fkey"
    FOREIGN KEY ("orgId", "orderId", "assignedLoadId")
    REFERENCES public."Load"("orgId", "orderId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "Vehicle_orgId_orderId_supersededByVehicleId_fkey"
    FOREIGN KEY ("orgId", "orderId", "supersededByVehicleId")
    REFERENCES public."Vehicle"("orgId", "orderId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- Order-scoped customer money. Overpayment is legal, so paidAmountCents has no
-- upper bound; negative recorded money is not legal.
CREATE TABLE public."OrderFinancials" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "grossRate" INTEGER NOT NULL,
  "paidAmountCents" INTEGER,
  "invoiceStatus" TEXT NOT NULL DEFAULT 'Pending',
  "dueDate" TIMESTAMP(3),
  "invoiceNumber" TEXT,
  "invoicedAt" TIMESTAMP(3),
  "sentAt" TIMESTAMP(3),
  "paidDate" TIMESTAMP(3),
  "paymentReference" TEXT,
  "qboDocId" TEXT,
  "qboStatus" TEXT,
  "qboSyncedAt" TIMESTAMP(3),
  "qboLastError" TEXT,
  "qboAttempts" INTEGER NOT NULL DEFAULT 0,
  "qboNextAttemptAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "OrderFinancials_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OrderFinancials_money_check" CHECK (
    "grossRate" >= 0
    AND ("paidAmountCents" IS NULL OR "paidAmountCents" >= 0)
    AND "qboAttempts" >= 0
  ),
  CONSTRAINT "OrderFinancials_invoiceStatus_check" CHECK (
    "invoiceStatus" IN ('Pending', 'Invoiced', 'Sent', 'Overdue', 'Paid')
  )
);

CREATE UNIQUE INDEX "OrderFinancials_orderId_key" ON public."OrderFinancials"("orderId");
CREATE UNIQUE INDEX "OrderFinancials_orgId_orderId_key"
  ON public."OrderFinancials"("orgId", "orderId");
CREATE UNIQUE INDEX "OrderFinancials_orgId_invoiceNumber_key"
  ON public."OrderFinancials"("orgId", "invoiceNumber");
CREATE INDEX "OrderFinancials_orgId_invoiceStatus_dueDate_idx"
  ON public."OrderFinancials"("orgId", "invoiceStatus", "dueDate");
CREATE INDEX "OrderFinancials_orgId_invoiceNumber_idx"
  ON public."OrderFinancials"("orgId", "invoiceNumber");

ALTER TABLE public."OrderFinancials"
  ADD CONSTRAINT "OrderFinancials_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "OrderFinancials_orgId_orderId_fkey"
    FOREIGN KEY ("orgId", "orderId") REFERENCES public."Order"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- Load-scoped allocation/driver pay. The row is omitted when no legitimate
-- money fact exists; when present, exact cents conservation is a DB invariant.
CREATE TABLE public."LoadCompensation" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "loadId" TEXT NOT NULL,
  "allocatedGrossCents" INTEGER NOT NULL,
  "driverPayCents" INTEGER NOT NULL,
  "netProfitCents" INTEGER NOT NULL,
  "allocationStatus" TEXT NOT NULL DEFAULT 'Draft',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "LoadCompensation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LoadCompensation_money_check" CHECK (
    "allocatedGrossCents" >= 0
    AND "driverPayCents" >= 0
    AND "netProfitCents" >= 0
    AND "netProfitCents" = "allocatedGrossCents" - "driverPayCents"
  ),
  -- Exact aggregate conservation lands with the locked Order confirmation
  -- transition; until then Phase 1 rows are database-enforced Draft only.
  CONSTRAINT "LoadCompensation_allocationStatus_check" CHECK (
    "allocationStatus" = 'Draft'
  )
);

CREATE UNIQUE INDEX "LoadCompensation_loadId_key" ON public."LoadCompensation"("loadId");
CREATE UNIQUE INDEX "LoadCompensation_orgId_orderId_loadId_key"
  ON public."LoadCompensation"("orgId", "orderId", "loadId");
CREATE INDEX "LoadCompensation_orgId_allocationStatus_idx"
  ON public."LoadCompensation"("orgId", "allocationStatus");

ALTER TABLE public."LoadCompensation"
  ADD CONSTRAINT "LoadCompensation_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "LoadCompensation_orgId_orderId_fkey"
    FOREIGN KEY ("orgId", "orderId") REFERENCES public."Order"("orgId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "LoadCompensation_orgId_orderId_loadId_fkey"
    FOREIGN KEY ("orgId", "orderId", "loadId")
    REFERENCES public."Load"("orgId", "orderId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- Full house RLS trio on every new tenant table. No explicit GRANT: production's
-- owner default privileges grant rls_app DML, while shadow DBs do not define that role.
ALTER TABLE public."Order" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Order" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."Order"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."Vehicle" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Vehicle" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."Vehicle"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."OrderFinancials" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."OrderFinancials" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."OrderFinancials"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

ALTER TABLE public."LoadCompensation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."LoadCompensation" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."LoadCompensation"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

COMMIT;
