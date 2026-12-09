import { defineConfig } from "prisma/config";
import path from "node:path";
import { config } from "dotenv";

// Load .env from project root
config({ path: path.resolve(__dirname, ".env") });

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    // Migrations run as the OWNER (neondb_owner) via MIGRATE_DATABASE_URL so they
    // can ALTER/own tables and manage RLS policies. Falls back to DATABASE_URL when
    // unset (pre-activation both are the owner URL → no behavior change until the
    // runtime is pointed at the non-bypass rls_app role).
    url: process.env["MIGRATE_DATABASE_URL"] || process.env["DATABASE_URL"],
  },
});
