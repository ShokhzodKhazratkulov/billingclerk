-- Generated with prisma migrate dev --create-only, then scoped to the new
-- fence. Unrelated legacy constraint renames / partial-index drift omitted.
BEGIN;

CREATE TABLE public."PtiSubmissionFence" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "clientMutationId" TEXT NOT NULL,
    "replacementClientMutationId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PtiSubmissionFence_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PtiSubmissionFence_distinct_identity_check"
      CHECK ("clientMutationId" <> "replacementClientMutationId")
);

CREATE UNIQUE INDEX "PtiSubmissionFence_orgId_driverId_clientMutationId_key"
  ON public."PtiSubmissionFence"("orgId", "driverId", "clientMutationId");
CREATE UNIQUE INDEX "PtiSubmissionFence_orgId_replacementClientMutationId_key"
  ON public."PtiSubmissionFence"("orgId", "replacementClientMutationId");

ALTER TABLE public."PtiSubmissionFence"
  ADD CONSTRAINT "PtiSubmissionFence_orgId_fkey" FOREIGN KEY ("orgId")
    REFERENCES public."Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "PtiSubmissionFence_orgId_driverId_fkey" FOREIGN KEY ("orgId", "driverId")
    REFERENCES public."Driver"("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public."PtiSubmissionFence" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."PtiSubmissionFence" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."PtiSubmissionFence"
  USING ("orgId" = current_setting('app.current_org', true))
  WITH CHECK ("orgId" = current_setting('app.current_org', true));

-- A delayed request must remain fenced forever. Runtime can append and read,
-- never rewrite/delete a fence. Explicitly override historical default ACLs.
-- The shadow database may have no runtime role yet.
DO $acl$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rls_app') THEN
    GRANT SELECT, INSERT ON public."PtiSubmissionFence" TO rls_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON public."PtiSubmissionFence" FROM rls_app;
  END IF;
END
$acl$;

COMMIT;
