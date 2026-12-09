-- Zero preserves legacy registrations until this installation's first ordered
-- write. Positive sequences are allocated durably on the installation before
-- HTTP, and compared under the installation advisory transaction lock.
-- Deploy and drain the previous server build before releasing ordered clients:
-- an old server does not understand the fence.
ALTER TABLE "MobileDevice"
  ADD COLUMN "registrationSequence" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "MobileDevice_registrationSequence_nonnegative"
    CHECK ("registrationSequence" >= 0);
