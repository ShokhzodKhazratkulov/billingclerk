-- Document.kind — what the file IS (declared at attach/ingest), decoupled from
-- `source` (the surface it arrived on). Comment-documented String union
-- "ratecon" | "evidence" (house style, no enum). This is the ONE truth for
-- verify-comparand eligibility (checks.ts): only a "ratecon" doc can be the
-- gross/VIN/route a load is checked against; "evidence" (POD/BOL/lumper/remittance
-- photo) can NEVER be a comparand, whatever its source. Additive + NOT NULL with a
-- fail-safe DEFAULT 'evidence' so every existing row + every future absent write
-- lands as evidence (the safe non-comparand). No RLS change — Document already
-- carries tenant_isolation + FORCE RLS (migration 20260710190000_document_substrate);
-- an additive column adds no gap.
ALTER TABLE "Document" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'evidence';

-- Backfill: the ratecon->create-load ingest surfaces (telegram, web-upload) are
-- ratecons BY CONSTRUCTION — mark their existing rows 'ratecon' so the verify agent
-- keeps treating them as the load's rate comparand. Everything else stays 'evidence':
-- 'email' attachments are broker remittances/correspondence (not the rate), and
-- 'manual-attach' rows predate the declare-at-attach UI so their kind is unknown →
-- evidence is the fail-safe (a mis-classified evidence doc just never fires a card;
-- a mis-classified ratecon would fire a FALSE card — under-flag discipline).
UPDATE "Document" SET "kind" = 'ratecon' WHERE "source" IN ('telegram', 'web-upload');
