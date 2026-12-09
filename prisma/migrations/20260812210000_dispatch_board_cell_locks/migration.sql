-- Every writer of a Load participates in the Dispatch board's logical
-- (org, driver, pickup-day) lock protocol. This closes races between a drag
-- request and non-board writers (create, drawer edit, bot/mobile updates).
-- The trigger acquires OLD/NEW cells in lexical order to avoid inverse-lock
-- deadlocks. Ordinary cell changes clear boardPosition; only the atomic board
-- move route sets app.dispatch_board_move='on' and supplies a full reordering.

CREATE OR REPLACE FUNCTION lock_dispatch_board_cells()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  old_key text;
  new_key text;
  first_key text;
  second_key text;
BEGIN
  IF TG_OP <> 'INSERT'
     AND OLD."pickupDate" IS NOT NULL
     AND OLD.status <> 'Cancelled' THEN
    old_key := 'dispatch-board:' || OLD."orgId" || ':' ||
      COALESCE(OLD."driverId", 'unassigned') || '|' ||
      to_char(OLD."pickupDate", 'YYYY-MM-DD');
  END IF;

  IF TG_OP <> 'DELETE'
     AND NEW."pickupDate" IS NOT NULL
     AND NEW.status <> 'Cancelled' THEN
    new_key := 'dispatch-board:' || NEW."orgId" || ':' ||
      COALESCE(NEW."driverId", 'unassigned') || '|' ||
      to_char(NEW."pickupDate", 'YYYY-MM-DD');
  END IF;

  first_key := LEAST(old_key, new_key);
  second_key := GREATEST(old_key, new_key);
  IF first_key IS NULL THEN first_key := COALESCE(old_key, new_key); END IF;
  IF first_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(first_key, 0));
  END IF;
  IF second_key IS NOT NULL AND second_key <> first_key THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(second_key, 0));
  END IF;

  IF TG_OP = 'UPDATE'
     AND old_key IS DISTINCT FROM new_key
     AND current_setting('app.dispatch_board_move', true) IS DISTINCT FROM 'on' THEN
    NEW."boardPosition" := NULL;
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "Load_dispatch_board_cell_lock" ON "Load";
CREATE TRIGGER "Load_dispatch_board_cell_lock"
BEFORE INSERT OR DELETE OR UPDATE OF "driverId", "pickupDate", status
ON "Load"
FOR EACH ROW
EXECUTE FUNCTION lock_dispatch_board_cells();
