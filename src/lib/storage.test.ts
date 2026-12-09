import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createDocumentKey, isOrgNamespacedKey } from "./storage";

// isOrgNamespacedKey is the defense-in-depth guard behind the fileKey IDOR fix
// (audit #1): before a stored key is ever handed to getDocumentUrl (which mints a
// presigned URL for whatever key it's given, in a SHARED bucket), the serve/write
// route asserts the key lives in THIS org's namespace. Row-scope ≠ pointer-scope,
// so a repointed key must be caught here even when the ROW belongs to the caller.
//
// cuids stand in for orgIds. putDocument mints keys as `documents/${datePrefix}/…`,
// with the org id at a surface-specific position:
//   - bare (web /api/upload + telegram): documents/${orgId}/…           (segment "")
//   - driver-docs upload:                documents/driver-docs/${orgId}/…
//   - org logo:                          documents/org-branding/${orgId}/…
//   - inspection photos + signatures:    documents/inspections/${orgId}/…
const ORG = "clh1orgaaaaaaaaaaaaaaaaaa";
const OTHER = "clh1orgbbbbbbbbbbbbbbbbbb";

describe("createDocumentKey — pre-dispatch identity", () => {
  it("mints a namespaced unpredictable key before the object-store call", () => {
    const first = createDocumentKey({
      datePrefix: `${ORG}/2026/08`,
      filename: "rate con #575112.pdf",
    });
    const second = createDocumentKey({
      datePrefix: `${ORG}/2026/08`,
      filename: "rate con #575112.pdf",
    });

    expect(first).toMatch(
      new RegExp(`^documents/${ORG}/2026/08/[0-9a-f-]{36}-rate_con__575112\\.pdf$`)
    );
    expect(second).not.toBe(first);
  });
});

describe("isOrgNamespacedKey — driver-docs namespace (serve-route guard)", () => {
  it("passes a key in the caller's own driver-docs namespace", () => {
    expect(
      isOrgNamespacedKey(`documents/driver-docs/${ORG}/2026/07/uuid-license.pdf`, ORG, "driver-docs")
    ).toBe(true);
  });

  it("fails another org's driver-docs key (the IDOR attempt)", () => {
    expect(
      isOrgNamespacedKey(`documents/driver-docs/${OTHER}/2026/07/uuid-license.pdf`, ORG, "driver-docs")
    ).toBe(false);
  });

  it("fails a path-traversal key even if it textually contains the prefix", () => {
    expect(
      isOrgNamespacedKey(`documents/driver-docs/${ORG}/../${OTHER}/2026/07/x.pdf`, ORG, "driver-docs")
    ).toBe(false);
    expect(isOrgNamespacedKey("../../etc/passwd", ORG, "driver-docs")).toBe(false);
  });

  it("fails an org-branding key from another org (wrong sub-namespace)", () => {
    expect(
      isOrgNamespacedKey(`documents/org-branding/${OTHER}/2026/logo.png`, ORG, "driver-docs")
    ).toBe(false);
  });

  it("fails the bare web-upload namespace when a driver-docs segment is required", () => {
    // A key minted by /api/upload must NOT satisfy the driver-docs serve guard.
    expect(isOrgNamespacedKey(`documents/${ORG}/2026/07/uuid-x.pdf`, ORG, "driver-docs")).toBe(false);
  });

  it("fails empty / null / undefined key", () => {
    expect(isOrgNamespacedKey("", ORG, "driver-docs")).toBe(false);
    expect(isOrgNamespacedKey(null, ORG, "driver-docs")).toBe(false);
    expect(isOrgNamespacedKey(undefined, ORG, "driver-docs")).toBe(false);
  });

  it("fails when orgId is empty (can't namespace to nothing)", () => {
    expect(isOrgNamespacedKey(`documents/driver-docs/${ORG}/2026/07/x.pdf`, "", "driver-docs")).toBe(false);
  });

  it("fails a sibling org whose id is a prefix of the caller's (no partial match)", () => {
    // The trailing "/" in the required prefix stops `${ORG}extra` from matching ${ORG}.
    expect(
      isOrgNamespacedKey(`documents/driver-docs/${ORG}extra/2026/07/x.pdf`, ORG, "driver-docs")
    ).toBe(false);
  });
});

describe("isOrgNamespacedKey — inspections namespace (eBOL photo/signature serve guard)", () => {
  it("passes a key in the caller's own inspections namespace", () => {
    expect(
      isOrgNamespacedKey(`documents/inspections/${ORG}/2026/07/uuid-photo.jpg`, ORG, "inspections")
    ).toBe(true);
  });

  it("fails another org's inspections key (the IDOR attempt)", () => {
    expect(
      isOrgNamespacedKey(`documents/inspections/${OTHER}/2026/07/uuid-photo.jpg`, ORG, "inspections")
    ).toBe(false);
  });

  it("fails a path-traversal key even if it textually contains the prefix", () => {
    expect(
      isOrgNamespacedKey(`documents/inspections/${ORG}/../${OTHER}/2026/07/x.jpg`, ORG, "inspections")
    ).toBe(false);
    expect(isOrgNamespacedKey("../../etc/passwd", ORG, "inspections")).toBe(false);
  });

  it("fails a driver-docs / bare-namespace key when the inspections segment is required", () => {
    // A key minted for another surface must NOT satisfy the inspections serve guard.
    expect(
      isOrgNamespacedKey(`documents/driver-docs/${ORG}/2026/07/x.pdf`, ORG, "inspections")
    ).toBe(false);
    expect(isOrgNamespacedKey(`documents/${ORG}/2026/07/uuid-x.pdf`, ORG, "inspections")).toBe(false);
  });

  it("fails empty / null / undefined key (and empty orgId)", () => {
    expect(isOrgNamespacedKey("", ORG, "inspections")).toBe(false);
    expect(isOrgNamespacedKey(null, ORG, "inspections")).toBe(false);
    expect(isOrgNamespacedKey(undefined, ORG, "inspections")).toBe(false);
    expect(isOrgNamespacedKey(`documents/inspections/${ORG}/2026/07/x.jpg`, "", "inspections")).toBe(false);
  });

  it("fails a sibling org whose id is a prefix of the caller's (no partial match)", () => {
    expect(
      isOrgNamespacedKey(`documents/inspections/${ORG}extra/2026/07/x.jpg`, ORG, "inspections")
    ).toBe(false);
  });
});

// R2_ENDPOINT exists ONLY so a local real-server gate can point this module at
// a local MinIO stub instead of live R2 — a genuine object-store round trip
// (PutObject, then read back) without R2 credentials or a call leaving the
// machine. Every test here uses a fresh module instance (vi.resetModules +
// dynamic import) because the S3Client the module builds is cached at module
// scope in `_client`; without a reset, whichever test runs first would decide
// the endpoint for every test after it in this file.
describe("R2_ENDPOINT override (local-gate escape hatch)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("R2_ACCOUNT_ID", "acct123");
    vi.stubEnv("R2_ACCESS_KEY_ID", "key123");
    vi.stubEnv("R2_SECRET_ACCESS_KEY", "secret123");
    vi.stubEnv("R2_BUCKET", "test-bucket");
    vi.stubEnv("R2_ENDPOINT", undefined);
    vi.stubEnv("VERCEL_ENV", undefined);
  });

  afterEach(() => {
    // Keep the environment object shared with Vitest's import.meta.env proxy.
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.doUnmock("@aws-sdk/client-s3");
  });

  it("refuses the override when VERCEL_ENV is production, before any S3Client is built", async () => {
    vi.stubEnv("R2_ENDPOINT", "http://127.0.0.1:9000");
    vi.stubEnv("VERCEL_ENV", "production");
    const s3Ctor = vi.fn();
    vi.doMock("@aws-sdk/client-s3", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@aws-sdk/client-s3")>();
      return { ...actual, S3Client: s3Ctor };
    });

    const { putDocument: freshPutDocument } = await import("./storage");
    await expect(
      freshPutDocument(new Uint8Array([1, 2, 3]), { datePrefix: "x/2026/09" })
    ).rejects.toThrow(/R2_ENDPOINT is set but refused.*production/i);
    // The throw happens inside resolveEndpoint, before `new S3Client(...)` —
    // proves this is a refusal, not a failed connection to a real endpoint.
    expect(s3Ctor).not.toHaveBeenCalled();
  });

  it("passes the override endpoint with forcePathStyle when VERCEL_ENV is not production", async () => {
    vi.stubEnv("R2_ENDPOINT", "http://127.0.0.1:9000");
    vi.stubEnv("VERCEL_ENV", "preview");
    const send = vi.fn().mockResolvedValue({});
    const s3Ctor = vi.fn(function () { return { send }; });
    vi.doMock("@aws-sdk/client-s3", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@aws-sdk/client-s3")>();
      return { ...actual, S3Client: s3Ctor };
    });

    const { putDocument: freshPutDocument } = await import("./storage");
    await freshPutDocument(new Uint8Array([1, 2, 3]), { datePrefix: "x/2026/09" });

    expect(s3Ctor).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: "http://127.0.0.1:9000", forcePathStyle: true })
    );
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("keeps the real R2 endpoint, unstyled, when R2_ENDPOINT is unset (prod-unchanged default)", async () => {
    const send = vi.fn().mockResolvedValue({});
    const s3Ctor = vi.fn(function () { return { send }; });
    vi.doMock("@aws-sdk/client-s3", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@aws-sdk/client-s3")>();
      return { ...actual, S3Client: s3Ctor };
    });

    const { putDocument: freshPutDocument } = await import("./storage");
    await freshPutDocument(new Uint8Array([1, 2, 3]), { datePrefix: "x/2026/09" });

    expect(s3Ctor).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: "https://acct123.r2.cloudflarestorage.com",
        forcePathStyle: false,
      })
    );
  });
});

/**
 * The refusal above keys on VERCEL_ENV, which only exists on Vercel. A
 * self-hosted or containerised runtime carries NODE_ENV=production and no
 * VERCEL_ENV at all, so it would have honored a stray R2_ENDPOINT silently and
 * written customer documents into whatever that host resolved to. NODE_ENV is
 * therefore the second refusal, escapable only by an explicit opt-in — while
 * VERCEL_ENV=production stays unconditional, opt-in or not.
 *
 * vi.stubEnv is used here (not direct assignment) because NODE_ENV is a
 * readonly union in the Next/Node type surface; unstubAllEnvs restores it.
 */
describe("R2_ENDPOINT refusal in a production runtime (NODE_ENV + VERCEL_ENV)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("R2_ACCOUNT_ID", "acct123");
    vi.stubEnv("R2_ACCESS_KEY_ID", "key123");
    vi.stubEnv("R2_SECRET_ACCESS_KEY", "secret123");
    vi.stubEnv("R2_BUCKET", "test-bucket");
    vi.stubEnv("R2_ENDPOINT", "http://127.0.0.1:9000");
    vi.stubEnv("VERCEL_ENV", undefined);
    vi.stubEnv("HAULSPAN_ALLOW_R2_ENDPOINT_OVERRIDE", undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.doUnmock("@aws-sdk/client-s3");
  });

  /** Mock the S3Client constructor and hand back a fresh module instance. */
  async function freshStorage() {
    const send = vi.fn().mockResolvedValue({});
    const s3Ctor = vi.fn(function () { return { send }; });
    vi.doMock("@aws-sdk/client-s3", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@aws-sdk/client-s3")>();
      return { ...actual, S3Client: s3Ctor };
    });
    const storage = await import("./storage");
    return { storage, s3Ctor };
  }

  it("refuses the override under NODE_ENV=production with no opt-in, before any S3Client is built", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { storage, s3Ctor } = await freshStorage();

    await expect(
      storage.putDocument(new Uint8Array([1]), { datePrefix: "x/2026/09" })
    ).rejects.toThrow(/R2_ENDPOINT is set but refused: NODE_ENV=production/);
    expect(s3Ctor).not.toHaveBeenCalled();
  });

  it("honors the override under NODE_ENV=production ONLY with the explicit opt-in, and says so in the log", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("HAULSPAN_ALLOW_R2_ENDPOINT_OVERRIDE", "1");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { storage, s3Ctor } = await freshStorage();

    await storage.putDocument(new Uint8Array([1]), { datePrefix: "x/2026/09" });

    expect(s3Ctor).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: "http://127.0.0.1:9000", forcePathStyle: true })
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/HAULSPAN_ALLOW_R2_ENDPOINT_OVERRIDE=1/);
  });

  it("treats any opt-in value other than \"1\" as no opt-in", async () => {
    vi.stubEnv("NODE_ENV", "production");
    // A truthiness check would let all three through; the refusal must survive
    // an operator's approximation of "yes".
    for (const value of ["true", "yes", "0", ""]) {
      vi.resetModules();
      vi.stubEnv("HAULSPAN_ALLOW_R2_ENDPOINT_OVERRIDE", value);
      const { storage, s3Ctor } = await freshStorage();
      await expect(
        storage.putDocument(new Uint8Array([1]), { datePrefix: "x/2026/09" })
      ).rejects.toThrow(/R2_ENDPOINT is set but refused: NODE_ENV=production/);
      expect(s3Ctor).not.toHaveBeenCalled();
    }
  });

  it("keeps refusing under VERCEL_ENV=production even WITH the opt-in set (no escape hatch for the deployed TMS)", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("HAULSPAN_ALLOW_R2_ENDPOINT_OVERRIDE", "1");
    const { storage, s3Ctor } = await freshStorage();

    await expect(
      storage.putDocument(new Uint8Array([1]), { datePrefix: "x/2026/09" })
    ).rejects.toThrow(/must never be used when VERCEL_ENV=production/);
    expect(s3Ctor).not.toHaveBeenCalled();
  });

  it("warns exactly once on a preview deploy carrying a stray R2_ENDPOINT, and not at all when the var is unset", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const previewRun = await freshStorage();
    await previewRun.storage.putDocument(new Uint8Array([1]), { datePrefix: "x/2026/09" });
    // Second call reuses the cached S3Client, so the operator gets one line,
    // not one per upload.
    await previewRun.storage.putDocument(new Uint8Array([1]), { datePrefix: "x/2026/09" });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/R2_ENDPOINT override active.*127\.0\.0\.1:9000/);

    warn.mockClear();
    vi.resetModules();
    vi.stubEnv("R2_ENDPOINT", undefined);
    expect(process.env.R2_ENDPOINT).toBeUndefined();
    const cleanRun = await freshStorage();
    await cleanRun.storage.putDocument(new Uint8Array([1]), { datePrefix: "x/2026/09" });
    expect(warn).not.toHaveBeenCalled();
    expect(cleanRun.s3Ctor).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: "https://acct123.r2.cloudflarestorage.com",
        forcePathStyle: false,
      })
    );
  });
});

describe("isOrgNamespacedKey — bare namespace (loads sourceDocumentKey guard)", () => {
  it("passes a key in the caller's own bare namespace (web /api/upload shape)", () => {
    expect(isOrgNamespacedKey(`documents/${ORG}/2026/07/uuid-ratecon.pdf`, ORG)).toBe(true);
  });

  it("fails another org's bare-namespace key", () => {
    expect(isOrgNamespacedKey(`documents/${OTHER}/2026/07/uuid-ratecon.pdf`, ORG)).toBe(false);
  });

  it("fails a driver-docs / org-branding key against the bare namespace", () => {
    expect(isOrgNamespacedKey(`documents/driver-docs/${ORG}/2026/07/x.pdf`, ORG)).toBe(false);
    expect(isOrgNamespacedKey(`documents/org-branding/${ORG}/2026/logo.png`, ORG)).toBe(false);
  });

  it("fails a traversal attempt in the bare namespace", () => {
    expect(isOrgNamespacedKey(`documents/${ORG}/../${OTHER}/x.pdf`, ORG)).toBe(false);
    expect(isOrgNamespacedKey(`documents/${ORG}/./${OTHER}/x.pdf`, ORG)).toBe(false);
  });

  it("passes a safe double dot embedded in the archived filename", () => {
    expect(
      isOrgNamespacedKey(
        `documents/${ORG}/2026/07/uuid-Work_learn_and_live_smarter..eml`,
        ORG
      )
    ).toBe(true);
  });

  it("rejects encoded traversal and URL delimiters before a redirect can canonicalize them", () => {
    const prefix = `documents/roadside-reports/${ORG}`;
    expect(isOrgNamespacedKey(`${prefix}/%2e%2e/${OTHER}/x.pdf`, ORG, "roadside-reports")).toBe(false);
    expect(isOrgNamespacedKey(`${prefix}/%252e%252e/${OTHER}/x.pdf`, ORG, "roadside-reports")).toBe(false);
    expect(isOrgNamespacedKey(`${prefix}/..\\${OTHER}/x.pdf`, ORG, "roadside-reports")).toBe(false);
    expect(isOrgNamespacedKey(`${prefix}/x.pdf?key=documents/${OTHER}/x.pdf`, ORG, "roadside-reports")).toBe(false);
    expect(isOrgNamespacedKey(`${prefix}/x.pdf#documents/${OTHER}/x.pdf`, ORG, "roadside-reports")).toBe(false);
  });
});
