-- better-auth's MCP plugin stores dynamically registered OAuth clients,
-- bearer/refresh tokens, and consent history in these three global auth tables.
-- Its token endpoint unconditionally reads user.name as a string after token
-- insertion, even for OAuth-only scopes. Align the legacy nullable column with
-- Better Auth's actual contract so issuance cannot commit then crash.
BEGIN;

ALTER TABLE public."User" ALTER COLUMN "name" SET NOT NULL;

CREATE TABLE public."OauthApplication" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "icon" TEXT,
  "metadata" TEXT,
  "clientId" TEXT NOT NULL,
  "clientSecret" TEXT,
  "redirectUrls" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "disabled" BOOLEAN NOT NULL DEFAULT false,
  "userId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OauthApplication_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OauthApplication_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES public."User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

-- The referenced clientId must be unique before dependent foreign keys are
-- declared; PostgreSQL validates that requirement when each table is created.
CREATE UNIQUE INDEX "OauthApplication_clientId_key"
  ON public."OauthApplication"("clientId");
CREATE INDEX "OauthApplication_userId_idx"
  ON public."OauthApplication"("userId");

-- MCP bearer requests have no active-org cookie/GUC. McpGrant is the narrow
-- bootstrap identity map that establishes orgId before withOrg can set RLS;
-- every call immediately re-reads active membership. It is deliberately NOT
-- RLS-governed and is mirrored in rls-coverage.test.ts BOOTSTRAP_EXEMPT.
CREATE TABLE public."McpGrant" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  -- Deliberately no client FK: OAuth client deletion must not erase historical
  -- grant/revocation evidence. Runtime resolution always requires a live token.
  "clientId" TEXT NOT NULL,
  "clientName" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastUsedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  CONSTRAINT "McpGrant_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "McpGrant_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES public."User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "McpGrant_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "McpGrant_orgId_idx" ON public."McpGrant"("orgId");
CREATE INDEX "McpGrant_userId_clientId_idx"
  ON public."McpGrant"("userId", "clientId");

-- C-1: a revoked tombstone must not permanently occupy the client/user slot.
-- Re-consent inserts a new row; orgId is never mutated under a live token.
CREATE UNIQUE INDEX "McpGrant_live_unique"
  ON public."McpGrant"("userId", "clientId")
  WHERE "revokedAt" IS NULL;

-- Better Auth deletes Verification when an authorization code is consumed.
-- Retain only a SHA-256 fingerprint so a later/simultaneous presentation can
-- identify and revoke the exact credential generation issued from that code.
CREATE TABLE public."McpAuthorizationCode" (
  "id" TEXT NOT NULL,
  "codeHash" TEXT NOT NULL,
  "mcpGrantId" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "redirectUri" TEXT NOT NULL,
  "codeChallenge" TEXT NOT NULL,
  "codeChallengeMethod" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "exchangeClaimedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "McpAuthorizationCode_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "McpAuthorizationCode_mcpGrantId_fkey"
    FOREIGN KEY ("mcpGrantId") REFERENCES public."McpGrant"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "McpAuthorizationCode_codeHash_key"
  ON public."McpAuthorizationCode"("codeHash");
CREATE INDEX "McpAuthorizationCode_mcpGrantId_idx"
  ON public."McpAuthorizationCode"("mcpGrantId");
-- Only abandoned, never-claimed codes may ever be expiry candidates. A future
-- sweeper must allow a grace period beyond the handler duration and clock skew.
-- Claimed replay evidence must remain for the live grant because refresh
-- descendants can outlive the original ten-minute code indefinitely.
CREATE INDEX "McpAuthorizationCode_unclaimed_expiry_idx"
  ON public."McpAuthorizationCode"("expiresAt")
  WHERE "exchangeClaimedAt" IS NULL;

CREATE TABLE public."OauthAccessToken" (
  "id" TEXT NOT NULL,
  "accessToken" TEXT NOT NULL,
  "refreshToken" TEXT NOT NULL,
  -- Atomic refresh rotation marker. The row stays available for its access
  -- token, while the paired refresh credential becomes single-use.
  "refreshTokenConsumedAt" TIMESTAMP(3),
  "accessTokenExpiresAt" TIMESTAMP(3) NOT NULL,
  "refreshTokenExpiresAt" TIMESTAMP(3) NOT NULL,
  "clientId" TEXT NOT NULL,
  "userId" TEXT,
  -- Immutable grant generation. An old bearer/code/refresh credential must
  -- never resolve through a later grant for the same user/client pair.
  "mcpGrantId" TEXT NOT NULL,
  "scopes" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OauthAccessToken_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OauthAccessToken_clientId_fkey"
    FOREIGN KEY ("clientId") REFERENCES public."OauthApplication"("clientId")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "OauthAccessToken_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES public."User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "OauthAccessToken_mcpGrantId_fkey"
    FOREIGN KEY ("mcpGrantId") REFERENCES public."McpGrant"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "OauthAccessToken_accessToken_key"
  ON public."OauthAccessToken"("accessToken");
CREATE UNIQUE INDEX "OauthAccessToken_refreshToken_key"
  ON public."OauthAccessToken"("refreshToken");
CREATE INDEX "OauthAccessToken_clientId_idx"
  ON public."OauthAccessToken"("clientId");
CREATE INDEX "OauthAccessToken_userId_idx"
  ON public."OauthAccessToken"("userId");
CREATE INDEX "OauthAccessToken_userId_clientId_idx"
  ON public."OauthAccessToken"("userId", "clientId");
CREATE INDEX "OauthAccessToken_mcpGrantId_idx"
  ON public."OauthAccessToken"("mcpGrantId");

CREATE TABLE public."OauthConsent" (
  "id" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "scopes" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "consentGiven" BOOLEAN NOT NULL,
  CONSTRAINT "OauthConsent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OauthConsent_clientId_fkey"
    FOREIGN KEY ("clientId") REFERENCES public."OauthApplication"("clientId")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "OauthConsent_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES public."User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "OauthConsent_clientId_idx"
  ON public."OauthConsent"("clientId");
CREATE INDEX "OauthConsent_userId_idx"
  ON public."OauthConsent"("userId");
CREATE INDEX "OauthConsent_userId_clientId_idx"
  ON public."OauthConsent"("userId", "clientId");

-- A grant is an immutable consent-generation identity. Runtime code may stamp
-- lastUsedAt or revoke it, but may never retarget its user/client/org tuple.
CREATE FUNCTION public.enforce_mcp_grant_identity_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  IF NEW."userId" IS DISTINCT FROM OLD."userId"
    OR NEW."clientId" IS DISTINCT FROM OLD."clientId"
    OR NEW."orgId" IS DISTINCT FROM OLD."orgId" THEN
    RAISE EXCEPTION 'MCP grant identity is immutable'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

CREATE TRIGGER "McpGrant_identity_immutable"
BEFORE UPDATE ON public."McpGrant"
FOR EACH ROW
EXECUTE FUNCTION public.enforce_mcp_grant_identity_immutable();

-- Serialize token insertion against revocation of the SAME grant generation.
-- If insertion locks first, revoke waits and then deletes the inserted token.
-- If revoke commits first, this exact-generation predicate rejects insertion,
-- even when the user has already consented into a newer grant/client pairing.
-- Keep the default SECURITY INVOKER boundary: the runtime role already receives
-- owner-default DML on these auth tables and the trigger needs no elevated power.
CREATE FUNCTION public.enforce_mcp_token_live_grant()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
  live_grant_id TEXT;
BEGIN
  IF NEW."userId" IS NULL THEN
    RAISE EXCEPTION 'MCP OAuth token requires a user'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT g."id"
  INTO live_grant_id
  FROM public."McpGrant" AS g
  WHERE g."id" = NEW."mcpGrantId"
    AND g."userId" = NEW."userId"
    AND g."clientId" = NEW."clientId"
    AND g."revokedAt" IS NULL
  FOR SHARE;

  IF live_grant_id IS NULL THEN
    RAISE EXCEPTION 'OAuth token requires its original live MCP grant'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

CREATE TRIGGER "OauthAccessToken_live_mcp_grant"
BEFORE INSERT ON public."OauthAccessToken"
FOR EACH ROW
EXECUTE FUNCTION public.enforce_mcp_token_live_grant();

COMMIT;
