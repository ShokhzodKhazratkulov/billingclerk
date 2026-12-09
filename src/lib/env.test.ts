import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { validateEnv } from "./env";

/**
 * Boot-time env validation. Runs against a scratch copy of process.env —
 * saved/restored around each case so the suite never depends on (or leaks
 * into) the real shell environment.
 */
const SAVED = { ...process.env };

function setEnv(vars: Record<string, string | undefined>) {
  process.env = { ...SAVED };
  delete process.env.DATABASE_URL;
  delete process.env.BETTER_AUTH_SECRET;
  delete process.env.VERCEL_ENV;
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

describe("validateEnv", () => {
  beforeEach(() => setEnv({}));
  afterEach(() => {
    process.env = { ...SAVED };
  });

  it("passes with a postgres URL and a long-enough auth secret", () => {
    setEnv({
      DATABASE_URL: "postgresql://user:pw@host/db?sslmode=require",
      BETTER_AUTH_SECRET: "0123456789abcdef",
    });
    expect(() => validateEnv()).not.toThrow();
  });

  it("accepts the postgres:// scheme variant", () => {
    setEnv({
      DATABASE_URL: "postgres://user:pw@host/db",
      BETTER_AUTH_SECRET: "0123456789abcdef",
    });
    expect(() => validateEnv()).not.toThrow();
  });

  it("throws naming DATABASE_URL when it is missing", () => {
    setEnv({ BETTER_AUTH_SECRET: "0123456789abcdef" });
    expect(() => validateEnv()).toThrow(/DATABASE_URL/);
  });

  it("throws when DATABASE_URL is not a postgres URL", () => {
    setEnv({
      DATABASE_URL: "mysql://user:pw@host/db",
      BETTER_AUTH_SECRET: "0123456789abcdef",
    });
    expect(() => validateEnv()).toThrow(/postgres/);
  });

  it("throws naming BETTER_AUTH_SECRET when it is too short", () => {
    setEnv({
      DATABASE_URL: "postgresql://user:pw@host/db",
      BETTER_AUTH_SECRET: "short",
    });
    expect(() => validateEnv()).toThrow(/BETTER_AUTH_SECRET/);
  });

  it("collects BOTH problems in one error message", () => {
    setEnv({});
    let message = "";
    try {
      validateEnv();
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/DATABASE_URL/);
    expect(message).toMatch(/BETTER_AUTH_SECRET/);
  });
});
