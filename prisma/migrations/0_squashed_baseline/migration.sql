-- Squashed baseline (2026-07-01) — authoritative pg_dump of the live Neon
-- schema, replacing 25 historical migrations whose folder order no longer
-- matched their real apply order (they were partially created via db push +
-- backdated folders; fresh-DB replay was impossible — caught by CI in PR #78).
-- Old folders remain in git history. On the live DB this baseline is marked
-- applied via prisma migrate resolve and never executes; fresh databases
-- (CI, new dev, disaster recovery) replay exactly the production schema,
-- including RLS policies, FORCE ROW LEVEL SECURITY and CHECK constraints.
--
-- PostgreSQL database dump
--

-- Dumped from database version 18.4 (eaf151e)
-- Dumped by pg_dump version 18.3

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

-- *not* creating schema, since initdb creates it

--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA public IS '';

--
-- Name: Account; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Account" (
    id text NOT NULL,
    "accountId" text NOT NULL,
    "providerId" text NOT NULL,
    "userId" text NOT NULL,
    "accessToken" text,
    "refreshToken" text,
    "idToken" text,
    "accessTokenExpiresAt" timestamp(3) without time zone,
    "refreshTokenExpiresAt" timestamp(3) without time zone,
    scope text,
    password text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: AppConfig; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."AppConfig" (
    id text NOT NULL,
    key text NOT NULL,
    value text NOT NULL,
    "isSecret" boolean DEFAULT true NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: AuditLog; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."AuditLog" (
    id text NOT NULL,
    "orgId" text NOT NULL,
    "userId" text,
    "userEmail" text,
    role text,
    action text NOT NULL,
    "entityType" text,
    "entityId" text,
    changes text,
    route text,
    ip text,
    "userAgent" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

ALTER TABLE ONLY public."AuditLog" FORCE ROW LEVEL SECURITY;

--
-- Name: Customer; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Customer" (
    id text NOT NULL,
    "orgId" text NOT NULL,
    name text NOT NULL,
    "contactName" text,
    email text,
    phone text,
    "mcNumber" text,
    "paymentTerms" text,
    status text DEFAULT 'Active'::text NOT NULL,
    "blocklistNote" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    address text,
    emails text[] DEFAULT ARRAY[]::text[],
    notes text,
    phones text[] DEFAULT ARRAY[]::text[],
    "usDot" text,
    zip text,
    CONSTRAINT "Customer_status_check" CHECK ((status = ANY (ARRAY['Active'::text, 'Blocked'::text])))
);

ALTER TABLE ONLY public."Customer" FORCE ROW LEVEL SECURITY;

--
-- Name: Driver; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Driver" (
    id text NOT NULL,
    name text NOT NULL,
    phone text,
    email text,
    "licenseNumber" text,
    "truckNumber" text,
    status text DEFAULT 'Active'::text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "marginPercent" double precision DEFAULT 0 NOT NULL,
    type text DEFAULT 'Company Driver'::text NOT NULL,
    "orgId" text NOT NULL,
    "weeklyCarCapacity" integer,
    CONSTRAINT "Driver_status_check" CHECK ((status = ANY (ARRAY['Active'::text, 'Inactive'::text]))),
    CONSTRAINT "Driver_type_check" CHECK ((type = ANY (ARRAY['Company Driver'::text, 'Owner Operator'::text, 'Lease Driver'::text])))
);

ALTER TABLE ONLY public."Driver" FORCE ROW LEVEL SECURITY;

--
-- Name: Financials; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Financials" (
    id text NOT NULL,
    "loadId" text NOT NULL,
    "grossRate" integer NOT NULL,
    "driverPay" integer NOT NULL,
    "netProfit" integer NOT NULL,
    "invoiceStatus" text DEFAULT 'Pending'::text NOT NULL,
    "dueDate" timestamp(3) without time zone,
    "invoiceNumber" text,
    "paidDate" timestamp(3) without time zone,
    "orgId" text NOT NULL,
    "qboDocId" text,
    "qboStatus" text,
    "qboSyncedAt" timestamp(3) without time zone,
    "invoicedAt" timestamp(3) without time zone,
    "sentAt" timestamp(3) without time zone,
    CONSTRAINT "Financials_invoiceStatus_check" CHECK (("invoiceStatus" = ANY (ARRAY['Pending'::text, 'Invoiced'::text, 'Sent'::text, 'Overdue'::text, 'Paid'::text])))
);

ALTER TABLE ONLY public."Financials" FORCE ROW LEVEL SECURITY;

--
-- Name: IngestionJob; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."IngestionJob" (
    id text NOT NULL,
    status text DEFAULT 'Pending'::text NOT NULL,
    "fileId" text NOT NULL,
    "chatId" text NOT NULL,
    kind text NOT NULL,
    "mimeType" text,
    filename text,
    attempts integer DEFAULT 0 NOT NULL,
    "maxAttempts" integer DEFAULT 3 NOT NULL,
    "lastError" text,
    "loadId" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "processedAt" timestamp(3) without time zone,
    "orgId" text NOT NULL,
    "updateId" bigint,
    "nextAttemptAt" timestamp(3) without time zone
);

ALTER TABLE ONLY public."IngestionJob" FORCE ROW LEVEL SECURITY;

--
-- Name: IngestionLog; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."IngestionLog" (
    id text NOT NULL,
    source text NOT NULL,
    "rawText" text NOT NULL,
    "parsedData" text,
    status text DEFAULT 'Pending'::text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "orgId" text NOT NULL
);

ALTER TABLE ONLY public."IngestionLog" FORCE ROW LEVEL SECURITY;

--
-- Name: Invitation; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Invitation" (
    id text NOT NULL,
    email text NOT NULL,
    "orgId" text,
    role text DEFAULT 'owner'::text NOT NULL,
    "newOrgName" text,
    "invitedBy" text,
    "acceptedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "expiresAt" timestamp(3) without time zone,
    token text
);

--
-- Name: Load; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Load" (
    id text NOT NULL,
    status text DEFAULT 'Pending'::text NOT NULL,
    "driverAssigned" text,
    origin text NOT NULL,
    destination text NOT NULL,
    "vehicleInfo" text,
    "customerName" text NOT NULL,
    dates text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "additionalNotes" text,
    "carrierContact" text,
    "carrierMC" text,
    "carrierName" text,
    "deliveryDate" timestamp(3) without time zone,
    "deliveryNotes" text,
    "destinationAddress" text,
    "destinationContact" text,
    "destinationType" text,
    "dispatchDate" timestamp(3) without time zone,
    "loadNumber" text,
    "originAddress" text,
    "originContact" text,
    "originType" text,
    "paymentTerms" text,
    "pickupDate" timestamp(3) without time zone,
    "pickupNotes" text,
    "shipperAddress" text,
    "shipperContact" text,
    "specialInstructions" text,
    "vehicleColor" text,
    "vehicleCount" integer DEFAULT 1 NOT NULL,
    "vehicleDimensions" text,
    "vehicleLotNumber" text,
    "vehicleType" text,
    "vehicleWeight" text,
    vin text,
    "driverId" text,
    "sourceDocumentKey" text,
    "orgId" text NOT NULL,
    "needsReview" boolean DEFAULT false NOT NULL,
    "contentHash" text,
    "settledOnSettlementId" text,
    "customerId" text,
    "promisedDeliveryDate" timestamp(3) without time zone,
    "distanceMiles" integer,
    "claimCents" integer DEFAULT 0 NOT NULL,
    CONSTRAINT "Load_status_check" CHECK ((status = ANY (ARRAY['Pending'::text, 'InTransit'::text, 'Delivered'::text, 'Cancelled'::text])))
);

ALTER TABLE ONLY public."Load" FORCE ROW LEVEL SECURITY;

--
-- Name: OrgConfig; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."OrgConfig" (
    id text NOT NULL,
    "orgId" text NOT NULL,
    key text NOT NULL,
    value text NOT NULL,
    "isSecret" boolean DEFAULT true NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

ALTER TABLE ONLY public."OrgConfig" FORCE ROW LEVEL SECURITY;

--
-- Name: Organization; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Organization" (
    id text NOT NULL,
    name text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: ReportTemplate; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ReportTemplate" (
    id text NOT NULL,
    "orgId" text NOT NULL,
    name text NOT NULL,
    config jsonb NOT NULL,
    "createdBy" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

ALTER TABLE ONLY public."ReportTemplate" FORCE ROW LEVEL SECURITY;

--
-- Name: Session; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Session" (
    id text NOT NULL,
    "expiresAt" timestamp(3) without time zone NOT NULL,
    token text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "ipAddress" text,
    "userAgent" text,
    "userId" text NOT NULL
);

--
-- Name: Settlement; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Settlement" (
    id text NOT NULL,
    "orgId" text NOT NULL,
    "driverId" text NOT NULL,
    "periodStart" timestamp(3) without time zone NOT NULL,
    "periodEnd" timestamp(3) without time zone NOT NULL,
    status text DEFAULT 'Draft'::text NOT NULL,
    "paymentMethod" text,
    "paidDate" timestamp(3) without time zone,
    notes text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "voidReason" text,
    "voidedAt" timestamp(3) without time zone,
    CONSTRAINT "Settlement_status_check" CHECK ((status = ANY (ARRAY['Draft'::text, 'Finalized'::text, 'Paid'::text, 'Voided'::text])))
);

ALTER TABLE ONLY public."Settlement" FORCE ROW LEVEL SECURITY;

--
-- Name: SettlementLine; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."SettlementLine" (
    id text NOT NULL,
    "orgId" text NOT NULL,
    "settlementId" text NOT NULL,
    kind text NOT NULL,
    "loadId" text,
    label text NOT NULL,
    "amountCents" integer NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

ALTER TABLE ONLY public."SettlementLine" FORCE ROW LEVEL SECURITY;

--
-- Name: TelegramUser; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."TelegramUser" (
    id text NOT NULL,
    "telegramId" text NOT NULL,
    "orgId" text NOT NULL,
    role text DEFAULT 'owner'::text NOT NULL,
    label text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

--
-- Name: User; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."User" (
    id text NOT NULL,
    email text NOT NULL,
    name text,
    image text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "emailVerified" boolean DEFAULT false NOT NULL
);

--
-- Name: UserOrganization; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."UserOrganization" (
    id text NOT NULL,
    "userId" text NOT NULL,
    "orgId" text NOT NULL,
    role text DEFAULT 'owner'::text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    status text DEFAULT 'active'::text NOT NULL
);

--
-- Name: Verification; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Verification" (
    id text NOT NULL,
    identifier text NOT NULL,
    value text NOT NULL,
    "expiresAt" timestamp(3) without time zone NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp(3) without time zone
);

--
--

--
-- Name: Account Account_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Account"
    ADD CONSTRAINT "Account_pkey" PRIMARY KEY (id);

--
-- Name: AppConfig AppConfig_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AppConfig"
    ADD CONSTRAINT "AppConfig_pkey" PRIMARY KEY (id);

--
-- Name: AuditLog AuditLog_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AuditLog"
    ADD CONSTRAINT "AuditLog_pkey" PRIMARY KEY (id);

--
-- Name: Customer Customer_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Customer"
    ADD CONSTRAINT "Customer_pkey" PRIMARY KEY (id);

--
-- Name: Driver Driver_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Driver"
    ADD CONSTRAINT "Driver_pkey" PRIMARY KEY (id);

--
-- Name: Financials Financials_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Financials"
    ADD CONSTRAINT "Financials_pkey" PRIMARY KEY (id);

--
-- Name: IngestionJob IngestionJob_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."IngestionJob"
    ADD CONSTRAINT "IngestionJob_pkey" PRIMARY KEY (id);

--
-- Name: IngestionLog IngestionLog_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."IngestionLog"
    ADD CONSTRAINT "IngestionLog_pkey" PRIMARY KEY (id);

--
-- Name: Invitation Invitation_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Invitation"
    ADD CONSTRAINT "Invitation_pkey" PRIMARY KEY (id);

--
-- Name: Load Load_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Load"
    ADD CONSTRAINT "Load_pkey" PRIMARY KEY (id);

--
-- Name: OrgConfig OrgConfig_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."OrgConfig"
    ADD CONSTRAINT "OrgConfig_pkey" PRIMARY KEY (id);

--
-- Name: Organization Organization_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Organization"
    ADD CONSTRAINT "Organization_pkey" PRIMARY KEY (id);

--
-- Name: ReportTemplate ReportTemplate_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ReportTemplate"
    ADD CONSTRAINT "ReportTemplate_pkey" PRIMARY KEY (id);

--
-- Name: Session Session_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Session"
    ADD CONSTRAINT "Session_pkey" PRIMARY KEY (id);

--
-- Name: SettlementLine SettlementLine_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."SettlementLine"
    ADD CONSTRAINT "SettlementLine_pkey" PRIMARY KEY (id);

--
-- Name: Settlement Settlement_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Settlement"
    ADD CONSTRAINT "Settlement_pkey" PRIMARY KEY (id);

--
-- Name: TelegramUser TelegramUser_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."TelegramUser"
    ADD CONSTRAINT "TelegramUser_pkey" PRIMARY KEY (id);

--
-- Name: UserOrganization UserOrganization_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UserOrganization"
    ADD CONSTRAINT "UserOrganization_pkey" PRIMARY KEY (id);

--
-- Name: User User_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."User"
    ADD CONSTRAINT "User_pkey" PRIMARY KEY (id);

--
-- Name: Verification Verification_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Verification"
    ADD CONSTRAINT "Verification_pkey" PRIMARY KEY (id);

--
--

--
-- Name: AppConfig_key_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "AppConfig_key_key" ON public."AppConfig" USING btree (key);

--
-- Name: AuditLog_orgId_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AuditLog_orgId_createdAt_idx" ON public."AuditLog" USING btree ("orgId", "createdAt");

--
-- Name: AuditLog_orgId_entityType_entityId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AuditLog_orgId_entityType_entityId_idx" ON public."AuditLog" USING btree ("orgId", "entityType", "entityId");

--
-- Name: Customer_orgId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Customer_orgId_idx" ON public."Customer" USING btree ("orgId");

--
-- Name: Customer_orgId_name_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Customer_orgId_name_key" ON public."Customer" USING btree ("orgId", name);

--
-- Name: Driver_orgId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Driver_orgId_idx" ON public."Driver" USING btree ("orgId");

--
-- Name: Financials_loadId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Financials_loadId_key" ON public."Financials" USING btree ("loadId");

--
-- Name: Financials_orgId_invoiceNumber_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Financials_orgId_invoiceNumber_idx" ON public."Financials" USING btree ("orgId", "invoiceNumber");

--
-- Name: Financials_orgId_invoiceNumber_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Financials_orgId_invoiceNumber_key" ON public."Financials" USING btree ("orgId", "invoiceNumber");

--
-- Name: Financials_orgId_invoiceStatus_dueDate_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Financials_orgId_invoiceStatus_dueDate_idx" ON public."Financials" USING btree ("orgId", "invoiceStatus", "dueDate");

--
-- Name: IngestionJob_orgId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "IngestionJob_orgId_idx" ON public."IngestionJob" USING btree ("orgId");

--
-- Name: IngestionJob_status_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "IngestionJob_status_createdAt_idx" ON public."IngestionJob" USING btree (status, "createdAt");

--
-- Name: IngestionJob_status_nextAttemptAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "IngestionJob_status_nextAttemptAt_idx" ON public."IngestionJob" USING btree (status, "nextAttemptAt");

--
-- Name: IngestionJob_updateId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "IngestionJob_updateId_key" ON public."IngestionJob" USING btree ("updateId");

--
-- Name: IngestionLog_orgId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "IngestionLog_orgId_idx" ON public."IngestionLog" USING btree ("orgId");

--
-- Name: Invitation_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Invitation_email_idx" ON public."Invitation" USING btree (email);

--
-- Name: Invitation_email_orgId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Invitation_email_orgId_key" ON public."Invitation" USING btree (email, "orgId");

--
-- Name: Invitation_token_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Invitation_token_key" ON public."Invitation" USING btree (token);

--
-- Name: Load_orgId_contentHash_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Load_orgId_contentHash_key" ON public."Load" USING btree ("orgId", "contentHash");

--
-- Name: Load_orgId_customerId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Load_orgId_customerId_idx" ON public."Load" USING btree ("orgId", "customerId");

--
-- Name: Load_orgId_driverId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Load_orgId_driverId_idx" ON public."Load" USING btree ("orgId", "driverId");

--
-- Name: Load_orgId_loadNumber_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Load_orgId_loadNumber_idx" ON public."Load" USING btree ("orgId", "loadNumber");

--
-- Name: Load_orgId_loadNumber_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Load_orgId_loadNumber_key" ON public."Load" USING btree ("orgId", "loadNumber");

--
-- Name: Load_orgId_pickupDate_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Load_orgId_pickupDate_idx" ON public."Load" USING btree ("orgId", "pickupDate");

--
-- Name: Load_orgId_settledOnSettlementId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Load_orgId_settledOnSettlementId_idx" ON public."Load" USING btree ("orgId", "settledOnSettlementId");

--
-- Name: Load_orgId_status_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Load_orgId_status_createdAt_idx" ON public."Load" USING btree ("orgId", status, "createdAt");

--
-- Name: OrgConfig_orgId_key_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "OrgConfig_orgId_key_key" ON public."OrgConfig" USING btree ("orgId", key);

--
-- Name: ReportTemplate_orgId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ReportTemplate_orgId_idx" ON public."ReportTemplate" USING btree ("orgId");

--
-- Name: ReportTemplate_orgId_name_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ReportTemplate_orgId_name_key" ON public."ReportTemplate" USING btree ("orgId", name);

--
-- Name: Session_token_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Session_token_key" ON public."Session" USING btree (token);

--
-- Name: SettlementLine_orgId_settlementId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "SettlementLine_orgId_settlementId_idx" ON public."SettlementLine" USING btree ("orgId", "settlementId");

--
-- Name: Settlement_orgId_driverId_periodEnd_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Settlement_orgId_driverId_periodEnd_idx" ON public."Settlement" USING btree ("orgId", "driverId", "periodEnd");

--
-- Name: Settlement_orgId_driverId_periodStart_periodEnd_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Settlement_orgId_driverId_periodStart_periodEnd_key" ON public."Settlement" USING btree ("orgId", "driverId", "periodStart", "periodEnd");

--
-- Name: Settlement_orgId_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Settlement_orgId_status_idx" ON public."Settlement" USING btree ("orgId", status);

--
-- Name: TelegramUser_orgId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "TelegramUser_orgId_idx" ON public."TelegramUser" USING btree ("orgId");

--
-- Name: TelegramUser_telegramId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "TelegramUser_telegramId_key" ON public."TelegramUser" USING btree ("telegramId");

--
-- Name: UserOrganization_orgId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UserOrganization_orgId_idx" ON public."UserOrganization" USING btree ("orgId");

--
-- Name: UserOrganization_userId_orgId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "UserOrganization_userId_orgId_key" ON public."UserOrganization" USING btree ("userId", "orgId");

--
-- Name: User_email_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "User_email_key" ON public."User" USING btree (email);

--
-- Name: Account Account_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Account"
    ADD CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: AuditLog AuditLog_orgId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AuditLog"
    ADD CONSTRAINT "AuditLog_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES public."Organization"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: Customer Customer_orgId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Customer"
    ADD CONSTRAINT "Customer_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES public."Organization"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: Driver Driver_orgId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Driver"
    ADD CONSTRAINT "Driver_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES public."Organization"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: Financials Financials_loadId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Financials"
    ADD CONSTRAINT "Financials_loadId_fkey" FOREIGN KEY ("loadId") REFERENCES public."Load"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: Financials Financials_orgId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Financials"
    ADD CONSTRAINT "Financials_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES public."Organization"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: IngestionJob IngestionJob_orgId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."IngestionJob"
    ADD CONSTRAINT "IngestionJob_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES public."Organization"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: IngestionLog IngestionLog_orgId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."IngestionLog"
    ADD CONSTRAINT "IngestionLog_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES public."Organization"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: Load Load_customerId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Load"
    ADD CONSTRAINT "Load_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES public."Customer"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: Load Load_driverId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Load"
    ADD CONSTRAINT "Load_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES public."Driver"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: Load Load_orgId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Load"
    ADD CONSTRAINT "Load_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES public."Organization"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: Load Load_settledOnSettlementId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Load"
    ADD CONSTRAINT "Load_settledOnSettlementId_fkey" FOREIGN KEY ("settledOnSettlementId") REFERENCES public."Settlement"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: OrgConfig OrgConfig_orgId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."OrgConfig"
    ADD CONSTRAINT "OrgConfig_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES public."Organization"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: ReportTemplate ReportTemplate_orgId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ReportTemplate"
    ADD CONSTRAINT "ReportTemplate_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES public."Organization"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: Session Session_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Session"
    ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: SettlementLine SettlementLine_orgId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."SettlementLine"
    ADD CONSTRAINT "SettlementLine_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES public."Organization"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: SettlementLine SettlementLine_settlementId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."SettlementLine"
    ADD CONSTRAINT "SettlementLine_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES public."Settlement"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: Settlement Settlement_driverId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Settlement"
    ADD CONSTRAINT "Settlement_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES public."Driver"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: Settlement Settlement_orgId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Settlement"
    ADD CONSTRAINT "Settlement_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES public."Organization"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: TelegramUser TelegramUser_orgId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."TelegramUser"
    ADD CONSTRAINT "TelegramUser_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES public."Organization"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: UserOrganization UserOrganization_orgId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UserOrganization"
    ADD CONSTRAINT "UserOrganization_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES public."Organization"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: UserOrganization UserOrganization_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UserOrganization"
    ADD CONSTRAINT "UserOrganization_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: AuditLog; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."AuditLog" ENABLE ROW LEVEL SECURITY;

--
-- Name: Customer; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."Customer" ENABLE ROW LEVEL SECURITY;

--
-- Name: Driver; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."Driver" ENABLE ROW LEVEL SECURITY;

--
-- Name: Financials; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."Financials" ENABLE ROW LEVEL SECURITY;

--
-- Name: IngestionJob; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."IngestionJob" ENABLE ROW LEVEL SECURITY;

--
-- Name: IngestionLog; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."IngestionLog" ENABLE ROW LEVEL SECURITY;

--
-- Name: Load; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."Load" ENABLE ROW LEVEL SECURITY;

--
-- Name: OrgConfig; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."OrgConfig" ENABLE ROW LEVEL SECURITY;

--
-- Name: ReportTemplate; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."ReportTemplate" ENABLE ROW LEVEL SECURITY;

--
-- Name: Settlement; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."Settlement" ENABLE ROW LEVEL SECURITY;

--
-- Name: SettlementLine; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."SettlementLine" ENABLE ROW LEVEL SECURITY;

--
-- Name: AuditLog tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."AuditLog" USING (("orgId" = current_setting('app.current_org'::text, true))) WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

--
-- Name: Customer tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."Customer" USING (("orgId" = current_setting('app.current_org'::text, true))) WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

--
-- Name: Driver tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."Driver" USING (("orgId" = current_setting('app.current_org'::text, true))) WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

--
-- Name: Financials tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."Financials" USING (("orgId" = current_setting('app.current_org'::text, true))) WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

--
-- Name: IngestionJob tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."IngestionJob" USING (("orgId" = current_setting('app.current_org'::text, true))) WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

--
-- Name: IngestionLog tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."IngestionLog" USING (("orgId" = current_setting('app.current_org'::text, true))) WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

--
-- Name: Load tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."Load" USING (("orgId" = current_setting('app.current_org'::text, true))) WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

--
-- Name: OrgConfig tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."OrgConfig" USING (("orgId" = current_setting('app.current_org'::text, true))) WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

--
-- Name: ReportTemplate tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."ReportTemplate" USING (("orgId" = current_setting('app.current_org'::text, true))) WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

--
-- Name: Settlement tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."Settlement" USING (("orgId" = current_setting('app.current_org'::text, true))) WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

--
-- Name: SettlementLine tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."SettlementLine" USING (("orgId" = current_setting('app.current_org'::text, true))) WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));

--
-- PostgreSQL database dump complete
--

