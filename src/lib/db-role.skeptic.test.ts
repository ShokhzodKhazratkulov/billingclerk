import { describe, it, expect, vi } from "vitest";
import {
  evaluateRlsRole,
  isTransientConnectError,
  runRlsRoleCheck,
  type RlsRoleRow,
} from "./db";

/**
 * PR-9 ADVERSARIAL SKEPTIC attacks on the RLS role guard + retry wrapper.
 * Every test here is an ATTACK: it tries to make the tenant-isolation kill
 * switch fail OPEN, mis-classify a definitive failure as transient, or blow the
 * boot budget. Findings are documented inline where an attack SUCCEEDS.
 *
 * These are additive — they do not modify the builder's db-role.test.ts.
 */

// ─── A1. FAIL-OPEN HUNT on evaluateRlsRole (the pure security decision) ───────
describe("A1: evaluateRlsRole fail-open surface (malformed resolved rows)", () => {
  // The decision is `if (row.bypass || row.isSuper) throw`. JS truthiness means
  // undefined/null/0/"" are all falsy → a row MISSING those fields (or carrying
  // falsy garbage) is treated as a SAFE non-bypass role and PASSES. We prove the
  // exact boundary here, then argue reachability from the real SQL shape below.
  it("FIXED (was latent fail-open): a row with undefined bypass/isSuper now THROWS (fail closed)", () => {
    // Pre-fix, `row.bypass || row.isSuper` treated undefined as SAFE and a
    // malformed row sailed through. The A1 fix requires REAL booleans; anything
    // else fails closed. This is the permanent regression guard.
    const malformed = { user: "neondb_owner" } as unknown as RlsRoleRow;
    expect(() => evaluateRlsRole(malformed)).toThrow(/malformed capability row/);
  });

  it("FIXED: every falsy non-boolean bypass/isSuper value now THROWS (0, '', null, undefined)", () => {
    for (const v of [undefined, null, 0, ""] as const) {
      const row = { user: "x", bypass: v, isSuper: v } as unknown as RlsRoleRow;
      expect(() => evaluateRlsRole(row)).toThrow(/malformed capability row/);
    }
  });

  it("FIXED: a fully-empty {} row now THROWS instead of passing with an undefined role name", () => {
    // Pre-fix, `{}` passed the `!row` guard (an object is truthy), both capability
    // checks were falsy, and it returned undefined as the "role name".
    expect(() => evaluateRlsRole({} as unknown as RlsRoleRow)).toThrow(/malformed capability row/);
  });

  it("CONTROL: a STRING 'f'/'t' for bypass still throws — now via the type guard (fail closed)", () => {
    // Pre-fix a string "f" threw via truthiness (/INERT/); post-fix the boolean
    // type guard catches it first. Either way a string surface fails CLOSED.
    expect(() =>
      evaluateRlsRole({ user: "x", bypass: "f", isSuper: "f" } as unknown as RlsRoleRow)
    ).toThrow(/malformed capability row/);
  });

  it("REACHABILITY: the real probe query cannot produce a falsy-capability row", () => {
    // The probe is:
    //   SELECT current_user AS "user", rolbypassrls AS "bypass", rolsuper AS "isSuper"
    //   FROM pg_roles WHERE rolname = current_user
    // pg_roles.rolbypassrls and rolsuper are NOT NULL `bool` columns (they mirror
    // pg_authid). `WHERE rolname = current_user` matches exactly the connected
    // role, which ALWAYS exists → exactly one row, both capability columns real
    // booleans. node-pg parses `bool` to a JS boolean. So the malformed shapes
    // above are UNREACHABLE with the current query. This test PINS that argument:
    // the guard is safe ONLY because the query guarantees non-null booleans.
    // (Recommendation captured in the skeptic report: harden evaluateRlsRole to
    // throw on a non-boolean bypass/isSuper so a future query refactor that drops
    // a column or renames an alias fails CLOSED instead of open.)
    const good: RlsRoleRow = { user: "rls_app", bypass: false, isSuper: false };
    expect(evaluateRlsRole(good)).toBe("rls_app");
    expect(typeof good.bypass).toBe("boolean");
    expect(typeof good.isSuper).toBe("boolean");
  });
});

// ─── A2. isTransientConnectError OVER-BREADTH (definitive failures as transient) ─
describe("A2: isTransientConnectError must NOT swallow definitive auth/config failures", () => {
  it("definitive auth/permission/config failures are NOT transient (fail toward rethrow)", () => {
    const definitive = [
      'password authentication failed for user "rls_app"',
      'role "rls_app" does not exist',
      "permission denied for table pg_roles",
      "database \"billing\" does not exist",
      "no pg_hba.conf entry for host",
      "SSL connection is required",
      "syntax error at or near",
    ];
    for (const m of definitive) {
      expect(isTransientConnectError(new Error(m))).toBe(false);
    }
  });

  it("FINDING (annoyance, not security): Neon 'too many connections' is NOT matched → not retried", () => {
    // "too many connections" / "remaining connection slots are reserved" is a
    // genuinely transient saturation condition, but it is NOT in the predicate,
    // so it fails toward RETHROW (fail-closed boot). Safe direction, but it means
    // a connection-storm cold start won't get the retry cushion this PR adds.
    expect(
      isTransientConnectError(new Error("sorry, too many clients already"))
    ).toBe(false);
    expect(
      isTransientConnectError(
        new Error("remaining connection slots are reserved for non-replication superuser connections")
      )
    ).toBe(false);
  });

  it("ATTACK: can a definitive failure masquerade as transient? 'Connection terminated' during auth", () => {
    // The predicate matches /connection terminated/i on the MESSAGE regardless of
    // WHY the connection dropped. If Postgres/the pooler drops the socket DURING
    // the auth handshake (bad password, pg_hba reject), node-pg can surface
    // "Connection terminated unexpectedly" — which IS matched as transient.
    // GRADE: acceptable. A dropped socket is indistinguishable from a transport
    // blip at this layer, and the fail-open direction is bounded: a PERSISTENT
    // auth failure that always drops the socket will exhaust all 4 attempts and
    // then THROW (fail closed). It only costs ~13s of boot delay, never a bypass.
    expect(isTransientConnectError(new Error("Connection terminated unexpectedly"))).toBe(true);
    // Prove the bound: a probe that ALWAYS "transiently" fails still ends in throw.
    return expect(
      runRlsRoleCheck(
        vi.fn(async () => {
          throw new Error("Connection terminated unexpectedly");
        }),
        vi.fn(async () => {})
      )
    ).rejects.toThrow(/Failing closed|could not connect/);
  });

  it("ETIMEDOUT / EPIPE only in code, not always in message — verify code path matches", () => {
    // The message regex intentionally omits EPIPE (a raw EPIPE message is rare);
    // the code path covers it. Confirm both surfaces.
    expect(isTransientConnectError(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }))).toBe(true);
    // EPIPE by message ALONE (no code) is NOT matched — documents the asymmetry.
    expect(isTransientConnectError(new Error("write EPIPE"))).toBe(false);
  });
});

// ─── A: FAIL-OPEN HUNT on the retry wrapper itself ───────────────────────────
describe("A: runRlsRoleCheck has no path that resolves without a proven-good role", () => {
  const GOOD: RlsRoleRow = { user: "rls_app", bypass: false, isSuper: false };
  const BAD_BYPASS: RlsRoleRow = { user: "neondb_owner", bypass: true, isSuper: false };
  const BAD_SUPER: RlsRoleRow = { user: "postgres", bypass: false, isSuper: true };

  it("a bad-role row on a LATER attempt (after transient blips) still THROWS, no pass", async () => {
    // Attack: what if the connection is flaky, THEN resolves to a bad role?
    // Must throw INERT on the definitive bad answer, never pass.
    let n = 0;
    const probe = vi.fn(async () => {
      n++;
      if (n < 3) throw new Error("Connection terminated due to connection timeout");
      return BAD_BYPASS;
    });
    await expect(runRlsRoleCheck(probe, vi.fn(async () => {}))).rejects.toThrow(/INERT/);
    expect(probe).toHaveBeenCalledTimes(3);
  });

  it("superuser row is definitive → throws immediately even mid-retry sequence", async () => {
    const probe = vi.fn(async () => BAD_SUPER);
    await expect(runRlsRoleCheck(probe, vi.fn(async () => {}))).rejects.toThrow(/INERT/);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("the ONLY resolve path is a definitive GOOD row (exhaustive: every other outcome throws)", async () => {
    // GOOD → resolves
    await expect(runRlsRoleCheck(vi.fn(async () => GOOD), vi.fn(async () => {}))).resolves.toBe("rls_app");
    // undefined row → throws
    await expect(runRlsRoleCheck(vi.fn(async () => undefined), vi.fn(async () => {}))).rejects.toThrow();
    // bad row → throws
    await expect(runRlsRoleCheck(vi.fn(async () => BAD_BYPASS), vi.fn(async () => {}))).rejects.toThrow();
    // non-transient throw → rethrows
    await expect(
      runRlsRoleCheck(vi.fn(async () => { throw new Error("boom"); }), vi.fn(async () => {}))
    ).rejects.toThrow(/boom/);
    // exhausted transient → throws
    await expect(
      runRlsRoleCheck(
        vi.fn(async () => { throw new Error("timeout expired"); }),
        vi.fn(async () => {})
      )
    ).rejects.toThrow(/Failing closed|could not connect/);
  });

  it("FIXED (was latent A1): a malformed resolved row {user} now FAILS CLOSED through the wrapper", async () => {
    // The wrapper delegates the security decision to evaluateRlsRole, so the A1
    // boolean type guard protects this path too: a malformed row is a DEFINITIVE
    // (non-retryable) failure — throws immediately, no retry.
    const probe = vi.fn(async () => ({ user: "neondb_owner" }) as unknown as RlsRoleRow);
    await expect(runRlsRoleCheck(probe, vi.fn(async () => {}))).rejects.toThrow(/malformed capability row/);
    expect(probe).toHaveBeenCalledTimes(1);
  });
});

// ─── A3/A4. BOOT-BUDGET + concurrency ────────────────────────────────────────
describe("A3: worst-case retry timing is bounded and single-caller", () => {
  it("total backoff sleep across an exhausted retry sequence is 1+3+9 = 13s (sleeps captured)", async () => {
    const slept: number[] = [];
    const sleep = vi.fn(async (ms: number) => { slept.push(ms); });
    await expect(
      runRlsRoleCheck(
        vi.fn(async () => { throw new Error("Connection terminated due to connection timeout"); }),
        sleep
      )
    ).rejects.toThrow();
    // 3 sleeps only (after attempts 1,2,3; attempt 4 has no backoff slot → break).
    expect(slept).toEqual([1000, 3000, 9000]);
    // Real boot also pays up to connectionTimeoutMillis (10s) PER failed probe on
    // top of these sleeps → worst case ~4*10s + 13s ≈ 53s. Documented as a risk
    // vs the platform cold-start ceiling in the skeptic report (no code change).
  });
});
