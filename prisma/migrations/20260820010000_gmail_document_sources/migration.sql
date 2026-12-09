-- Exact Gmail navigation for archived email Documents.
--
-- This is a separate proof row rather than nullable provider columns on
-- Document. A Gmail connection can therefore be deleted/revoked without any
-- cascade path to the permanent archived Document. The proof row itself may
-- disappear, which safely degrades the UI to the archived-original link.

CREATE UNIQUE INDEX "Document_orgId_id_key"
  ON public."Document"("orgId", "id");

CREATE TABLE public."GmailDocumentSource" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "gmailConnectionId" TEXT NOT NULL,
    "gmailMessageId" TEXT NOT NULL,
    "gmailThreadId" TEXT NOT NULL,
    "verificationMethod" TEXT NOT NULL,
    "documentSha256" TEXT NOT NULL,
    "gmailRawSha256" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GmailDocumentSource_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "GmailDocumentSource_verification_method_check"
      CHECK ("verificationMethod" IN ('gmail-api-intake', 'gmail-api-raw-sha256')),
    CONSTRAINT "GmailDocumentSource_message_id_size_check"
      CHECK (char_length("gmailMessageId") BETWEEN 1 AND 200),
    CONSTRAINT "GmailDocumentSource_thread_id_size_check"
      CHECK (char_length("gmailThreadId") BETWEEN 1 AND 200),
    CONSTRAINT "GmailDocumentSource_sha256_shape_check"
      CHECK (
        "documentSha256" ~ '^[0-9a-f]{64}$'
        AND "gmailRawSha256" ~ '^[0-9a-f]{64}$'
      ),
    CONSTRAINT "GmailDocumentSource_exact_bytes_check"
      CHECK ("documentSha256" = "gmailRawSha256")
);

CREATE UNIQUE INDEX "GmailDocumentSource_documentId_key"
  ON public."GmailDocumentSource"("documentId");
CREATE UNIQUE INDEX "GmailDocumentSource_orgId_documentId_key"
  ON public."GmailDocumentSource"("orgId", "documentId");
CREATE INDEX "GmailDocumentSource_org_connection_thread_idx"
  ON public."GmailDocumentSource"("orgId", "gmailConnectionId", "gmailThreadId");

ALTER TABLE public."GmailDocumentSource"
  ADD CONSTRAINT "GmailDocumentSource_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES public."Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE public."GmailDocumentSource"
  ADD CONSTRAINT "GmailDocumentSource_org_document_fkey"
  FOREIGN KEY ("orgId", "documentId")
  REFERENCES public."Document"("orgId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE public."GmailDocumentSource"
  ADD CONSTRAINT "GmailDocumentSource_org_connection_fkey"
  FOREIGN KEY ("orgId", "gmailConnectionId")
  REFERENCES public."GmailConnection"("orgId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE public."GmailDocumentSource" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."GmailDocumentSource" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."GmailDocumentSource"
  USING (("orgId" = current_setting('app.current_org'::text, true)))
  WITH CHECK (("orgId" = current_setting('app.current_org'::text, true)));
