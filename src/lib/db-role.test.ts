import { describe, it, expect, vi } from "vitest";
import pg from "pg";
import {
  evaluateRlsRole,
  isTransientConnectError,
  makeRlsRoleVerifier,
  runRlsRoleCheck,
  type RlsRoleRow,
} from "./db";

/**
 * RLS role guard coverage.
 *
 * Pure half: both decision branches of evaluateRlsRole, no DB needed.
 *
 * Live half (skips without DATABASE_URL, runs in CI's Postgres container and
 * against any locally-sourced DB): an ORACLE test — independently query
 * pg_roles for the connected role's bypass capability, then require
 * assertRlsRole to throw iff the oracle says the role can bypass RLS. In CI
 * the container connects as the `postgres` superuser, so this exercises the
 * guard's THROW path on every PR; against a properly-configured rls_app URL
 * it exercises the pass path. Either way the guard's behavior is proven
 * against the real connection, not assumed.
 */

describe("evaluateRlsRole (pure)", () => {
  it("passes a NOBYPASSRLS non-superuser role and returns its name", () => {
    expect(
      evaluateRlsRole({ user: "rls_app", bypass: false, isSuper: false })
    ).toBe("rls_app");
  });

  it("throws on BYPASSRLS", () => {
    expect(() =>
      evaluateRlsRole({ user: "neondb_owner", bypass: true, isSuper: false })
    ).toThrow(/INERT/);
  });

  it("throws on superuser even when rolbypassrls is false", () => {
    expect(() =>
      evaluateRlsRole({ user: "postgres", bypass: false, isSuper: true })
    ).toThrow(/INERT/);
  });

  it("throws when the role row cannot be resolved", () => {
    expect(() => evaluateRlsRole(undefined)).toThrow(/current_user/);
  });
});

describe("isTransientConnectError", () => {
  it("matches the pool acquire timeout message (the measured prod failure)", () => {
    expect(
      isTransientConnectError(
        new Error("Connection terminated due to connection timeout")
      )
    ).toBe(true);
  });
  it("matches a dropped socket message", () => {
    expect(isTransientConnectError(new Error("Connection terminated unexpectedly"))).toBe(true);
  });
  it("matches pg connect 'timeout expired'", () => {
    expect(isTransientConnectError(new Error("timeout expired"))).toBe(true);
  });
  it("matches the live Neon pooler authentication timeout without treating auth rejection as transient", () => {
    expect(isTransientConnectError(new Error("Authentication timed out"))).toBe(true);
    expect(isTransientConnectError(new Error("password authentication failed"))).toBe(false);
  });
  it("matches socket error codes", () => {
    for (const code of ["ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "EPIPE", "ENOTFOUND"]) {
      expect(isTransientConnectError(Object.assign(new Error("x"), { code }))).toBe(true);
    }
  });
  it("does NOT match a definitive DB/auth error (must not be retried)", () => {
    expect(isTransientConnectError(new Error('permission denied for table "pg_roles"'))).toBe(false);
    expect(isTransientConnectError(new Error("password authentication failed"))).toBe(false);
    expect(isTransientConnectError(new Error("syntax error at or near"))).toBe(false);
  });
  it("does NOT match non-error inputs", () => {
    expect(isTransientConnectError(undefined)).toBe(false);
    expect(isTransientConnectError(null)).toBe(false);
    expect(isTransientConnectError("Connection terminated")).toBe(false); // a bare string, no .message
  });
});

describe("runRlsRoleCheck (retry wrapper)", () => {
  const GOOD: RlsRoleRow = { user: "rls_app", bypass: false, isSuper: false };
  const BAD: RlsRoleRow = { user: "neondb_owner", bypass: true, isSuper: false };
  const transient = () => new Error("Connection terminated due to connection timeout");
  const noSleep = vi.fn(async () => {}); // don't actually wait in tests

  it("transient failures then success → retries then RESOLVES the good role", async () => {
    let calls = 0;
    const probe = vi.fn(async () => {
      calls++;
      if (calls < 3) throw transient(); // fail attempts 1 & 2
      return GOOD; // succeed on attempt 3
    });
    await expect(runRlsRoleCheck(probe, noSleep)).resolves.toBe("rls_app");
    expect(probe).toHaveBeenCalledTimes(3);
    expect(noSleep).toHaveBeenCalledTimes(2); // slept between the two failures
  });

  it("transient failures that EXHAUST all attempts → THROWS (fail closed)", async () => {
    const probe = vi.fn(async () => {
      throw transient();
    });
    await expect(runRlsRoleCheck(probe, vi.fn(async () => {}))).rejects.toThrow(
      /FAILED: could not connect|Failing closed/
    );
    // 4 total attempts = 1 initial + 3 backoff retries.
    expect(probe).toHaveBeenCalledTimes(4);
  });

  it("definitive BAD-role answer → THROWS immediately WITHOUT retry", async () => {
    const probe = vi.fn(async () => BAD);
    const sleep = vi.fn(async () => {});
    await expect(runRlsRoleCheck(probe, sleep)).rejects.toThrow(/INERT/);
    expect(probe).toHaveBeenCalledTimes(1); // no retry on a definitive answer
    expect(sleep).not.toHaveBeenCalled();
  });

  it("definitive GOOD-role answer on first try → resolves with no retry", async () => {
    const probe = vi.fn(async () => GOOD);
    const sleep = vi.fn(async () => {});
    await expect(runRlsRoleCheck(probe, sleep)).resolves.toBe("rls_app");
    expect(probe).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("a NON-transient probe error → rethrown immediately, NOT retried", async () => {
    const probe = vi.fn(async () => {
      throw new Error("password authentication failed for user");
    });
    const sleep = vi.fn(async () => {});
    await expect(runRlsRoleCheck(probe, sleep)).rejects.toThrow(/password authentication failed/);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("undefined row (unresolvable current_user) is definitive → throws, no retry", async () => {
    const probe = vi.fn(async () => undefined);
    const sleep = vi.fn(async () => {});
    await expect(runRlsRoleCheck(probe, sleep)).rejects.toThrow(/current_user/);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe("makeRlsRoleVerifier (request-time guard)", () => {
  const GOOD: RlsRoleRow = { user: "rls_app", bypass: false, isSuper: false };

  it("shares one live probe across concurrent first operations", async () => {
    let resolveProbe: ((row: RlsRoleRow) => void) | undefined;
    const probe = vi.fn(
      () =>
        new Promise<RlsRoleRow>((resolve) => {
          resolveProbe = resolve;
        })
    );
    const verify = makeRlsRoleVerifier(probe);
    const first = verify();
    const second = verify();

    expect(probe).toHaveBeenCalledTimes(1);
    resolveProbe?.(GOOD);
    await Promise.all([first, second]);
    await verify();
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("does not poison the verifier after a transient connection failure", async () => {
    const probe = vi
      .fn<() => Promise<RlsRoleRow>>()
      .mockRejectedValueOnce(new Error("Authentication timed out"))
      .mockResolvedValueOnce(GOOD);
    const verify = makeRlsRoleVerifier(probe);

    await expect(verify()).rejects.toThrow(/Authentication timed out/);
    await expect(verify()).resolves.toBeUndefined();
    await expect(verify()).resolves.toBeUndefined();
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("never memoizes a definitive unsafe-role answer", async () => {
    const probe = vi.fn(async () => ({
      user: "neondb_owner",
      bypass: true,
      isSuper: false,
    }));
    const verify = makeRlsRoleVerifier(probe);

    await expect(verify()).rejects.toThrow(/INERT/);
    await expect(verify()).rejects.toThrow(/INERT/);
    expect(probe).toHaveBeenCalledTimes(2);
  });
});

const DB_URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);

describe.skipIf(!DB_URL)("assertRlsRole (live oracle)", () => {
  it("throws iff the connected role can actually bypass RLS", async () => {
    const pool = new pg.Pool({ connectionString: DB_URL });
    let canBypass: boolean;
    try {
      const { rows } = await pool.query<{ can_bypass: boolean }>(
        `SELECT (rolbypassrls OR rolsuper) AS can_bypass
         FROM pg_roles WHERE rolname = current_user`
      );
      canBypass = rows[0].can_bypass;
    } finally {
      await pool.end();
    }

    const { assertRlsRole } = await import("./db");
    if (canBypass) {
      await expect(assertRlsRole()).rejects.toThrow(/INERT/);
    } else {
      await expect(assertRlsRole()).resolves.toBeUndefined();
    }
  });
});
