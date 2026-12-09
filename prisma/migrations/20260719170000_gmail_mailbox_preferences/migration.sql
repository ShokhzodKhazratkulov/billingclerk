-- Durable, connection-scoped Gmail intake and compose preferences.
-- Empty AllExcept preserves the behavior of every existing mailbox.
ALTER TABLE "GmailConnection"
  ADD COLUMN "intakeMode" TEXT NOT NULL DEFAULT 'AllExcept',
  ADD COLUMN "intakeLabelIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "sendConfirmationMode" TEXT NOT NULL DEFAULT 'Never',
  ADD COLUMN "replyCcMode" TEXT NOT NULL DEFAULT 'Never',
  ADD COLUMN "signatureOnNew" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "signatureOnReply" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "GmailConnection"
  ADD CONSTRAINT "GmailConnection_intakeMode_check"
    CHECK ("intakeMode" IN ('AllExcept', 'OnlySelected')),
  ADD CONSTRAINT "GmailConnection_intakeLabelIds_count_check"
    CHECK (cardinality("intakeLabelIds") <= 100),
  ADD CONSTRAINT "GmailConnection_sendConfirmationMode_check"
    CHECK ("sendConfirmationMode" IN ('Never', 'Replies', 'Always')),
  ADD CONSTRAINT "GmailConnection_replyCcMode_check"
    CHECK ("replyCcMode" IN ('Never', 'Ask', 'Always'));
