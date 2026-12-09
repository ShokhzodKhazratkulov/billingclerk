import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(
  process.cwd(),
  "prisma/migrations/20260812210000_dispatch_board_cell_locks/migration.sql"
), "utf8");

describe("Dispatch board cell-lock migration", () => {
  it("locks tenant/driver/day cells for every Load ingress and egress writer", () => {
    expect(sql).toContain("BEFORE INSERT OR DELETE OR UPDATE OF");
    expect(sql).toContain("pg_advisory_xact_lock(hashtextextended(first_key, 0))");
    expect(sql).toContain("COALESCE(NEW.\"driverId\", 'unassigned')");
    expect(sql).toContain("NEW.status <> 'Cancelled'");
  });

  it("clears stale positions on ordinary cell changes but preserves atomic board moves", () => {
    expect(sql).toContain("old_key IS DISTINCT FROM new_key");
    expect(sql).toContain("current_setting('app.dispatch_board_move', true)");
    expect(sql).toContain("NEW.\"boardPosition\" := NULL");
  });
});
