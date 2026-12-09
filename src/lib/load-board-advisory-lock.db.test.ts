import { describe, expect, it, vi } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

vi.mock("server-only", () => ({}));

const liveDatabaseUrl = process.env.LIVE_DATABASE_URL;
const runLive = process.env.RUN_LIVE_DB_TESTS === "1" && !!liveDatabaseUrl;

describe.skipIf(!runLive)("Dispatch advisory lock through Prisma adapter", () => {
  it("returns a supported scalar instead of PostgreSQL void/P2010", async () => {
    const pool = new pg.Pool({ connectionString: liveDatabaseUrl, max: 1 });
    const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    try {
      const rows = await prisma.$transaction((tx) => tx.$queryRaw<Array<{ locked: number }>>(Prisma.sql`
        SELECT 1 AS locked
        FROM pg_advisory_xact_lock(
          hashtextextended(${`codex-dispatch-lock-test:${crypto.randomUUID()}`}, 0)
        )
      `));
      expect(rows).toEqual([{ locked: 1 }]);
    } finally {
      await prisma.$disconnect();
      await pool.end();
    }
  });
});
