-- D2 — Document.brokerReplyId (broker-reply attachment capture).
--   The Resend INBOUND webhook (a broker's dunning reply) can carry PDF/image
--   attachments — a remittance advice, a signed rate-con, a proof of payment.
--   Today those are silently dropped (ParsedInboundEmail parses only text/html).
--   D2 persists each usable attachment as a Document (source "email", loadId
--   NULL, uploadedById NULL) tied back to the BrokerReply it arrived on, so the
--   evidence survives on the /agents reply card as a download.
--
--   Additive + NULLABLE (every existing Document backfills NULL — they predate
--   this surface). onDelete SET NULL so a Document OUTLIVES its reply's deletion
--   as an honest orphan record of what was ingested (same stance as loadId).
--   No RLS change: "Document" already carries tenant_isolation + FORCE RLS
--   (migration 20260710190000_document_substrate); a nullable column adds no gap.

-- AlterTable: Document.brokerReplyId — loose pointer to the inbound reply this
-- attachment arrived on. NULL for every non-email Document (telegram/web-upload/
-- manual-attach never set it).
ALTER TABLE "Document" ADD COLUMN "brokerReplyId" TEXT;

-- CreateIndex: org-scoped lookup of a reply's attachments (the reply card's GET).
CREATE INDEX "Document_orgId_brokerReplyId_idx" ON "Document"("orgId", "brokerReplyId");

-- AddForeignKey (SET NULL — a document survives its reply's deletion as an orphan
-- audit record, mirroring the loadId FK's stance in the D1 substrate migration).
ALTER TABLE "Document" ADD CONSTRAINT "Document_brokerReplyId_fkey" FOREIGN KEY ("brokerReplyId") REFERENCES "BrokerReply"("id") ON DELETE SET NULL ON UPDATE CASCADE;
