import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * The PAYER_FAMILIES → CustomerPayerAlias seed (recall fix F3). Pins the properties that make
 * it safe to run against production:
 *  - it resolves names to customer IDS at seed time, and reports (never guesses) a family that
 *    resolves to zero or 2+ customers;
 *  - it is a DRY RUN by default;
 *  - it is idempotent — the second pass writes nothing new;
 *  - it never writes a row for a member that already resolves by a customer's own name.
 *
 * withOrg seam + a fake tx backing customer/customerPayerAlias, in the house style.
 */
interface AliasRow {
  orgId: string;
  normalizedKey: string;
  customerId: string;
  createdByUserId: string | null;
  source: string;
}

let customers: { id: string; orgId: string; name: string }[];
let aliases: AliasRow[];

const fakeTx = {
  $executeRaw: async () => 0,
  customer: {
    findMany: async ({ where }: { where: { orgId: string } }) =>
      customers.filter((c) => c.orgId === where.orgId).map((c) => ({ id: c.id, name: c.name })),
  },
  customerPayerAlias: {
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const key = `${data.orgId as string}::${data.normalizedKey as string}`;
      if (aliases.some((a) => `${a.orgId}::${a.normalizedKey}` === key)) {
        throw Object.assign(new Error("Unique constraint failed on CustomerPayerAlias_org_key_key"), {
          code: "P2002",
        });
      }
      aliases.push({
        orgId: data.orgId as string,
        normalizedKey: data.normalizedKey as string,
        customerId: data.customerId as string,
        createdByUserId: (data.createdByUserId as string | null) ?? null,
        source: data.source as string,
      });
      return { id: `alias${aliases.length}` };
    },
    // The conflict-read: after a unique violation the store reads the winning row to tell
    // "already knew this" apart from "a human mapped it elsewhere".
    findFirst: async ({ where }: { where: { orgId: string; normalizedKey: string } }) =>
      aliases.find((a) => a.orgId === where.orgId && a.normalizedKey === where.normalizedKey) ?? null,
  },
};

vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) => Promise.resolve(fn(fakeTx)),
}));

import { seedPayerAliasesForOrg, formatSkips } from "./seed-payer-aliases";

beforeEach(() => {
  customers = [];
  aliases = [];
});

describe("seedPayerAliasesForOrg", () => {
  it("DRY RUN by default: plans the rows, writes nothing", async () => {
    customers = [{ id: "cust_ready", orgId: "org1", name: "Ready Logistics, LLC" }];
    const res = await seedPayerAliasesForOrg("org1", { write: false });
    expect(aliases).toEqual([]);
    expect(res.rows.every((r) => r.result === "planned")).toBe(true);
    expect(res.rows.map((r) => r.normalizedKey).sort()).toEqual(
      ["COX", "COXAUTO", "COXAUTOMOTIVE", "MANHEIM", "MANHEIMUS"].sort()
    );
  });

  it("--write: resolves the Cox family to the org's ONE customer and stamps source 'seed'", async () => {
    customers = [{ id: "cust_ready", orgId: "org1", name: "Ready Logistics, LLC" }];
    const res = await seedPayerAliasesForOrg("org1", { write: true });
    expect(res.created).toBe(5);
    expect(aliases.every((a) => a.source === "seed" && a.createdByUserId === null)).toBe(true);
    expect(aliases.every((a) => a.customerId === "cust_ready")).toBe(true);
    // The member that IS the customer's own name is deliberately not written — it already
    // resolves directly, and a row would be data a later rename could contradict.
    expect(aliases.some((a) => a.normalizedKey === "READYLOGISTICS")).toBe(false);
  });

  it("IDEMPOTENT: a second pass writes nothing new and reports every row as 'exists'", async () => {
    customers = [{ id: "cust_ready", orgId: "org1", name: "Ready Logistics, LLC" }];
    await seedPayerAliasesForOrg("org1", { write: true });
    const second = await seedPayerAliasesForOrg("org1", { write: true });
    expect(second.created).toBe(0);
    expect(second.existing).toBe(5);
    expect(second.conflicts).toBe(0);
    expect(aliases).toHaveLength(5);
  });

  it("CONFLICT: a key a human already mapped to a DIFFERENT customer is reported, never overwritten", async () => {
    customers = [{ id: "cust_ready", orgId: "org1", name: "Ready Logistics, LLC" }];
    // An operator taught COX → cust_manheim on a card before the seed ran. The human's row
    // wins; the seed must say so BY NAME instead of counting it as a quiet "exists".
    aliases = [
      { orgId: "org1", normalizedKey: "COX", customerId: "cust_manheim", createdByUserId: "u9", source: "human" },
    ];
    const res = await seedPayerAliasesForOrg("org1", { write: true });
    expect(res.created).toBe(4);
    expect(res.existing).toBe(0);
    expect(res.conflicts).toBe(1);
    const conflictRow = res.rows.find((r) => r.normalizedKey === "COX");
    expect(conflictRow).toMatchObject({ result: "conflict", existingCustomerId: "cust_manheim" });
    // The human-taught row is untouched — re-pointing a payer is a deliberate act.
    expect(aliases.find((a) => a.normalizedKey === "COX")?.customerId).toBe("cust_manheim");
    expect(aliases.find((a) => a.normalizedKey === "COX")?.source).toBe("human");
  });

  it("SKIPS an ambiguous family with a named reason instead of picking one (2+ customers)", async () => {
    customers = [
      { id: "cust_ready", orgId: "org1", name: "Ready Logistics" },
      { id: "cust_manheim", orgId: "org1", name: "Manheim" },
    ];
    const res = await seedPayerAliasesForOrg("org1", { write: true });
    expect(aliases).toEqual([]);
    const cox = res.skipped.find((s) => s.family.includes("COXAUTOMOTIVE"));
    expect(cox?.reason).toBe("ambiguous");
    expect(cox?.customerIds.sort()).toEqual(["cust_manheim", "cust_ready"]);
    expect(formatSkips(res).some((l) => l.includes("a human must decide"))).toBe(true);
  });

  it("SKIPS a family no customer matches (nothing to alias to), and says so", async () => {
    customers = [{ id: "cust_x", orgId: "org1", name: "Some Unrelated Broker" }];
    const res = await seedPayerAliasesForOrg("org1", { write: true });
    expect(aliases).toEqual([]);
    expect(res.skipped.every((s) => s.reason === "no-customer")).toBe(true);
    expect(formatSkips(res).every((l) => l.includes("nothing to alias to"))).toBe(true);
  });

  it("seeds the ACV family from the customer's OFFICIAL post-rename name (D-2026-0711-1's case)", async () => {
    customers = [{ id: "cust_acv", orgId: "org1", name: "ACV Transportation LLC" }];
    const res = await seedPayerAliasesForOrg("org1", { write: true });
    expect(res.rows.map((r) => r.normalizedKey).sort()).toEqual(
      ["ACV", "ACVAUCTIONS", "ACVTRANSPORT"].sort()
    );
    expect(aliases.every((a) => a.customerId === "cust_acv")).toBe(true);
  });
});
