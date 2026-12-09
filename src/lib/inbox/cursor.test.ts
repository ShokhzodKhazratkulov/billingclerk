import { describe, it, expect, beforeEach, afterAll } from "vitest";
import {
  inboxCursorScopeHash,
  inboxFilterHash,
  mintInboxCursor,
  verifyInboxCursor,
  type InboxCursorFields,
} from "./cursor";
import { canonicalInboxFilters } from "./list-types";

const ENV_KEY = "BETTER_AUTH_SECRET";
const ORIGINAL = process.env[ENV_KEY];

beforeEach(() => {
  process.env[ENV_KEY] = "inbox-cursor-test-secret-0123456789";
});

afterAll(() => {
  if (ORIGINAL === undefined) delete process.env[ENV_KEY];
  else process.env[ENV_KEY] = ORIGINAL;
});

const FILTERS = canonicalInboxFilters({ view: "open" });
const HASH = inboxFilterHash(FILTERS);

function fields(over: Partial<InboxCursorFields> = {}): InboxCursorFields {
  return {
    orgId: "org_a",
    priorityRank: 1000,
    exposureBand: 0,
    exposureCents: 250_00,
    priorityAt: "2026-08-18T10:00:00.000Z",
    id: "item_1",
    asOf: "2026-08-18T12:00:00.000Z",
    filterHash: HASH,
    ...over,
  };
}

describe("inbox cursor", () => {
  it("round-trips every sort-key field", () => {
    const result = verifyInboxCursor(mintInboxCursor(fields()), {
      orgId: "org_a",
      filterHash: HASH,
    });
    expect(result).toEqual({ status: "valid", cursor: fields() });
  });

  it("carries an UNPRICED position (band 1 / cents null) without losing the null", () => {
    const unpriced = fields({ exposureBand: 1, exposureCents: null });
    const result = verifyInboxCursor(mintInboxCursor(unpriced), {
      orgId: "org_a",
      filterHash: HASH,
    });
    expect(result.status).toBe("valid");
    // A null that came back as 0 would restart the traversal at the top of the
    // priced band — the C-5 failure wearing a pagination costume.
    expect(result.status === "valid" && result.cursor.exposureCents).toBeNull();
  });

  it("rejects an edited payload as `tampered`, before parsing its JSON", () => {
    const token = mintInboxCursor(fields());
    const [payload, signature] = token.split(".");
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    decoded.exposureCents = 999_999_00;
    const forged = Buffer.from(JSON.stringify(decoded), "utf8").toString("base64url");
    expect(verifyInboxCursor(`${forged}.${signature}`, { orgId: "org_a", filterHash: HASH })).toEqual(
      { status: "tampered" }
    );
  });

  it("is tenant-bound: another org cannot resume this traversal", () => {
    const token = mintInboxCursor(fields());
    expect(verifyInboxCursor(token, { orgId: "org_b", filterHash: HASH })).toEqual({
      status: "filter-mismatch",
    });
  });

  it("is filter-bound: the same position under different filters is refused", () => {
    const token = mintInboxCursor(fields());
    const other = inboxFilterHash(canonicalInboxFilters({ view: "open", sourceAgent: "recon" }));
    expect(verifyInboxCursor(token, { orgId: "org_a", filterHash: other })).toEqual({
      status: "filter-mismatch",
    });
  });

  it("refuses a band outside the closed {0,1} vocabulary", () => {
    // The DB CHECK does NOT constrain the column to {0,1} — it only ties band 1
    // to a NULL cents. So a cursor claiming band 2 with null cents would pass a
    // naive `band !== 0` coherence test while naming a position no row occupies,
    // silently truncating the traversal. The payload schema is the gate.
    for (const band of [2, -1, 7]) {
      const token = mintInboxCursor(fields({ exposureBand: band, exposureCents: null }));
      expect(verifyInboxCursor(token, { orgId: "org_a", filterHash: HASH })).toEqual({
        status: "malformed",
      });
    }
  });

  it("refuses a position that contradicts the band/cents CHECK", () => {
    // Band 0 says "priced", cents null says "unpriced". A position like that
    // cannot exist in the table, so resuming from it is nonsense, not a page.
    const token = mintInboxCursor(fields({ exposureBand: 0, exposureCents: null }));
    expect(verifyInboxCursor(token, { orgId: "org_a", filterHash: HASH })).toEqual({
      status: "malformed",
    });
  });

  it("treats a structurally broken token as `malformed`, never as valid", () => {
    for (const token of ["", "no-dot", "a.b.c", "....", "x."]) {
      expect(verifyInboxCursor(token, { orgId: "org_a", filterHash: HASH }).status).not.toBe(
        "valid"
      );
    }
  });

  it("throws rather than signing under an empty key when the secret is missing or short", () => {
    delete process.env[ENV_KEY];
    expect(() => mintInboxCursor(fields())).toThrow(/BETTER_AUTH_SECRET/);
    process.env[ENV_KEY] = "tooshort";
    expect(() => mintInboxCursor(fields())).toThrow(/BETTER_AUTH_SECRET/);
  });

  it("hashes filters by VALUE, not by object identity or key order", () => {
    expect(inboxFilterHash(canonicalInboxFilters({ view: "open", q: " acme " }))).toBe(
      inboxFilterHash(canonicalInboxFilters({ q: "acme", view: "open" }))
    );
    expect(inboxFilterHash(canonicalInboxFilters({ view: "open" }))).not.toBe(
      inboxFilterHash(canonicalInboxFilters({ view: "activity" }))
    );
  });

  it("binds fixed-purpose cursor consumers to distinct scopes", () => {
    expect(inboxCursorScopeHash("mcp:list_pending_proposals:v1")).toBe(
      inboxCursorScopeHash("mcp:list_pending_proposals:v1")
    );
    expect(inboxCursorScopeHash("mcp:list_pending_proposals:v1")).not.toBe(
      inboxCursorScopeHash("mcp:another_list:v1")
    );
  });
});
