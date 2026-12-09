-- Constant-time Gmail Pub/Sub tenant bootstrap.
--
-- A push notification identifies only a Gmail address, before app.current_org
-- can be set. Scanning Organization/GmailConnection rows is both O(tenants) and
-- incompatible with deny-by-default RLS. This private global index stores only
-- HMAC(normalized email) -> opaque tenant/connection IDs. It contains no raw
-- address, token, message, subject, or body.
--
-- Direct runtime access to both tables and the HMAC helper is revoked. The only
-- runtime capability is an exact-match SECURITY DEFINER resolver returning the
-- two IDs needed to enter withOrg; every GmailConnection/content read after
-- bootstrap remains FORCE-RLS governed.

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;

CREATE TABLE public."GmailPushRoutingKey" (
  "id" SMALLINT NOT NULL,
  "secret" BYTEA NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "GmailPushRoutingKey_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GmailPushRoutingKey_singleton_check" CHECK ("id" = 1),
  CONSTRAINT "GmailPushRoutingKey_secret_size_check"
    CHECK (octet_length("secret") = 32)
);

INSERT INTO public."GmailPushRoutingKey" ("id", "secret")
VALUES (1, public.gen_random_bytes(32));

CREATE TABLE public."GmailPushRoute" (
  "emailRoutingHash" VARCHAR(64) NOT NULL,
  "orgId" TEXT NOT NULL,
  "gmailConnectionId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "GmailPushRoute_pkey" PRIMARY KEY ("emailRoutingHash"),
  CONSTRAINT "GmailPushRoute_gmailConnectionId_key"
    UNIQUE ("gmailConnectionId"),
  CONSTRAINT "GmailPushRoute_hash_shape_check"
    CHECK ("emailRoutingHash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "GmailPushRoute_connection_fkey"
    FOREIGN KEY ("orgId", "gmailConnectionId")
    REFERENCES public."GmailConnection"("orgId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

-- Purpose-private HMAC primitive. STRICT makes NULL fail closed. The fixed
-- pg_catalog search_path plus schema-qualified relation/pgcrypto call prevents
-- object-shadowing inside this SECURITY DEFINER boundary.
CREATE FUNCTION public.gmail_push_routing_hash(input_email TEXT)
RETURNS TEXT
LANGUAGE sql
STABLE
STRICT
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
  SELECT pg_catalog.encode(
    public.hmac(
      pg_catalog.convert_to(
        pg_catalog.lower(pg_catalog.btrim(input_email)),
        'UTF8'
      ),
      k."secret",
      'sha256'
    ),
    'hex'
  )
  FROM public."GmailPushRoutingKey" AS k
  WHERE k."id" = 1
$function$;

-- Return zero or one exact route. Validation mirrors the application boundary;
-- malformed input never reaches the HMAC/table lookup. The primary key on the
-- HMAC makes an ambiguous active route structurally impossible.
CREATE FUNCTION public.resolve_gmail_push_route(input_email TEXT)
RETURNS TABLE ("orgId" TEXT, "connectionId" TEXT)
LANGUAGE plpgsql
STABLE
STRICT
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  normalized_email TEXT := pg_catalog.lower(pg_catalog.btrim(input_email));
  first_at INTEGER;
BEGIN
  first_at := pg_catalog.strpos(normalized_email, '@');
  IF normalized_email = ''
    OR pg_catalog.char_length(normalized_email) > 320
    OR normalized_email ~ E'[\\r\\n]'
    OR first_at <= 1
    OR first_at = pg_catalog.char_length(normalized_email)
    OR pg_catalog.strpos(
      pg_catalog.substr(normalized_email, first_at + 1),
      '@'
    ) > 0
  THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT r."orgId", r."gmailConnectionId"
  FROM public."GmailPushRoute" AS r
  WHERE r."emailRoutingHash" =
    public.gmail_push_routing_hash(normalized_email);
END
$function$;

-- The route lifecycle is atomic with GmailConnection activation, email change,
-- tenant move, and revocation. A second active connection for the same
-- normalized address collides on GmailPushRoute_pkey and rolls the activation
-- back instead of making delivery ambiguous.
CREATE FUNCTION public.sync_gmail_push_route()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  normalized_email TEXT;
BEGIN
  IF TG_OP = 'UPDATE'
    AND OLD."status" IS NOT DISTINCT FROM NEW."status"
    AND OLD."emailAddress" IS NOT DISTINCT FROM NEW."emailAddress"
    AND OLD."orgId" IS NOT DISTINCT FROM NEW."orgId"
  THEN
    RETURN NEW;
  END IF;

  IF TG_OP <> 'INSERT' THEN
    DELETE FROM public."GmailPushRoute"
    WHERE "gmailConnectionId" = OLD."id";
  END IF;

  IF TG_OP <> 'DELETE' AND NEW."status" = 'Active' THEN
    normalized_email := pg_catalog.lower(pg_catalog.btrim(NEW."emailAddress"));
    IF normalized_email = ''
      OR pg_catalog.char_length(normalized_email) > 320
      OR normalized_email ~ E'[\\r\\n]'
      OR pg_catalog.strpos(normalized_email, '@') <= 1
      OR pg_catalog.strpos(normalized_email, '@') =
        pg_catalog.char_length(normalized_email)
      OR pg_catalog.strpos(
        pg_catalog.substr(
          normalized_email,
          pg_catalog.strpos(normalized_email, '@') + 1
        ),
        '@'
      ) > 0
    THEN
      RAISE EXCEPTION 'Active Gmail connection has an invalid routing address'
        USING ERRCODE = 'check_violation';
    END IF;

    INSERT INTO public."GmailPushRoute" (
      "emailRoutingHash",
      "orgId",
      "gmailConnectionId"
    )
    VALUES (
      public.gmail_push_routing_hash(normalized_email),
      NEW."orgId",
      NEW."id"
    );
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$function$;

-- Fail the migration loudly if legacy data is already ambiguous. No raw email
-- is included in the exception/detail or persisted in the route table.
DO $block$
DECLARE
  duplicate_hash TEXT;
  invalid_active_count INTEGER;
BEGIN
  SELECT pg_catalog.count(*)::INTEGER
  INTO invalid_active_count
  FROM public."GmailConnection" AS c
  WHERE c."status" = 'Active'
    AND (
      pg_catalog.lower(pg_catalog.btrim(c."emailAddress")) = ''
      OR pg_catalog.char_length(
        pg_catalog.lower(pg_catalog.btrim(c."emailAddress"))
      ) > 320
      OR pg_catalog.lower(pg_catalog.btrim(c."emailAddress")) ~ E'[\\r\\n]'
      OR pg_catalog.strpos(
        pg_catalog.lower(pg_catalog.btrim(c."emailAddress")),
        '@'
      ) <= 1
      OR pg_catalog.strpos(
        pg_catalog.lower(pg_catalog.btrim(c."emailAddress")),
        '@'
      ) = pg_catalog.char_length(
        pg_catalog.lower(pg_catalog.btrim(c."emailAddress"))
      )
      OR pg_catalog.strpos(
        pg_catalog.substr(
          pg_catalog.lower(pg_catalog.btrim(c."emailAddress")),
          pg_catalog.strpos(
            pg_catalog.lower(pg_catalog.btrim(c."emailAddress")),
            '@'
          ) + 1
        ),
        '@'
      ) > 0
    );

  IF invalid_active_count > 0 THEN
    RAISE EXCEPTION
      'Cannot create Gmail push routes: invalid active routing address';
  END IF;

  SELECT public.gmail_push_routing_hash(c."emailAddress")
  INTO duplicate_hash
  FROM public."GmailConnection" AS c
  WHERE c."status" = 'Active'
  GROUP BY public.gmail_push_routing_hash(c."emailAddress")
  HAVING pg_catalog.count(*) > 1
  LIMIT 1;

  IF duplicate_hash IS NOT NULL THEN
    RAISE EXCEPTION
      'Cannot create Gmail push routes: duplicate active normalized address';
  END IF;
END
$block$;

-- Backfill every existing active connection without an application secret or a
-- tenant scan. The migration owner performs one indexed-table build pass.
INSERT INTO public."GmailPushRoute" (
  "emailRoutingHash",
  "orgId",
  "gmailConnectionId"
)
SELECT
  public.gmail_push_routing_hash(c."emailAddress"),
  c."orgId",
  c."id"
FROM public."GmailConnection" AS c
WHERE c."status" = 'Active';

CREATE TRIGGER "GmailConnection_sync_push_route"
AFTER INSERT OR DELETE OR UPDATE OF "status", "emailAddress", "orgId"
ON public."GmailConnection"
FOR EACH ROW
EXECUTE FUNCTION public.sync_gmail_push_route();

-- Tables created by the migration owner inherit the project's default DML
-- grants to rls_app in production. Explicitly remove those bootstrap-secret
-- capabilities, including PUBLIC's default function EXECUTE. Only exact route
-- resolution is granted back to the runtime role. The conditional block keeps
-- prisma migrate dev's shadow database working when rls_app does not exist.
REVOKE ALL PRIVILEGES ON TABLE public."GmailPushRoutingKey" FROM PUBLIC;
REVOKE ALL PRIVILEGES ON TABLE public."GmailPushRoute" FROM PUBLIC;
REVOKE ALL PRIVILEGES
  ON FUNCTION public.gmail_push_routing_hash(TEXT) FROM PUBLIC;
REVOKE ALL PRIVILEGES
  ON FUNCTION public.resolve_gmail_push_route(TEXT) FROM PUBLIC;
REVOKE ALL PRIVILEGES
  ON FUNCTION public.sync_gmail_push_route() FROM PUBLIC;

DO $block$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rls_app') THEN
    EXECUTE
      'REVOKE ALL PRIVILEGES ON TABLE public."GmailPushRoutingKey" FROM rls_app';
    EXECUTE
      'REVOKE ALL PRIVILEGES ON TABLE public."GmailPushRoute" FROM rls_app';
    EXECUTE
      'REVOKE ALL PRIVILEGES ON FUNCTION public.gmail_push_routing_hash(TEXT) FROM rls_app';
    EXECUTE
      'REVOKE ALL PRIVILEGES ON FUNCTION public.sync_gmail_push_route() FROM rls_app';
    EXECUTE
      'GRANT EXECUTE ON FUNCTION public.resolve_gmail_push_route(TEXT) TO rls_app';
  END IF;
END
$block$;
