-- IngestionJob.mediaGroupId — the Telegram album (media_group_id) an enqueued job
-- belongs to. A photographed rate-con sent as 2-4 photos arrives as N SEPARATE
-- webhook updates, EACH with the SAME media_group_id (present ONLY on album
-- members). Before this column every member became its own job → its own parse →
-- its own Load: N phantom loads for one order (the "import mash" defect class).
--
-- Capturing it lets the worker (a) NOT claim a half-arrived album (settle window:
-- claim a group only once its NEWEST member is older than one worker cadence), and
-- (b) claim the whole group atomically and parse it as ONE document → one Load,
-- N Document rows.
--
-- Additive + NULLABLE: a non-album message (single photo, PDF, voice, text) keeps
-- mediaGroupId NULL and flows EXACTLY as today — zero behavior change. No RLS block:
-- IngestionJob already carries tenant_isolation + FORCE RLS (baseline migration);
-- an additive column adds no gap.
ALTER TABLE "IngestionJob" ADD COLUMN "mediaGroupId" TEXT;

-- Supporting index for the group settle/claim query. The worker, per org, finds an
-- album's members and its NEWEST member's createdAt by (orgId, chatId, mediaGroupId)
-- — the album key. Composite so the grouping predicate is index-served rather than a
-- scan of the org's whole IngestionJob history. NULL mediaGroupId rows (every
-- non-album job) are indexed too but never queried through this path.
CREATE INDEX "IngestionJob_orgId_chatId_mediaGroupId_idx" ON "IngestionJob"("orgId", "chatId", "mediaGroupId");
