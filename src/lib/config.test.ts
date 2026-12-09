import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";

/**
 * Audit #3 — platform AI credentials are ENV-ONLY: getAppConfig must resolve
 * them from process.env WITHOUT touching the (global, non-RLS) AppConfig
 * table, so a poisoned/injected row can neither overwrite nor leak it, and
 * setAppConfig must refuse to write them at all. Retired provider names and the
 * old model picker remain tombstoned against legacy rows. Other platform keys
 * keep the DB-first behavior. Mock @/lib/db with the repo's default-export convention.
 */
vi.mock("@/lib/db", () => ({
  default: { appConfig: { findUnique: vi.fn(), upsert: vi.fn() } },
}));

import prisma from "@/lib/db";
import {
  getAppConfig,
  setAppConfig,
  ENV_ONLY_KEYS,
  OPERATOR_ONLY_CONFIG_KEYS,
} from "./config";
import { ACC1_CANONICAL_WRITES_KEY } from "./payments/payment-cutover";

const findUnique = prisma.appConfig.findUnique as unknown as ReturnType<typeof vi.fn>;
const upsert = prisma.appConfig.upsert as unknown as ReturnType<typeof vi.fn>;

const savedEnv = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  process.env = { ...savedEnv };
});

describe("ENV_ONLY_KEYS", () => {
  it("pins the active OpenRouter key and retired provider-secret tombstones", () => {
    expect([...ENV_ONLY_KEYS].sort()).toEqual([
      "BEDROCK_ACCESS_KEY_ID",
      "BEDROCK_REGION",
      "BEDROCK_SECRET_ACCESS_KEY",
      "GEMINI_API_KEY",
      "OPENROUTER_API_KEY",
    ]);
  });
});

describe("getAppConfig", () => {
  it("env-only key returns process.env value and NEVER reads the DB, even if a row exists", async () => {
    process.env.BEDROCK_SECRET_ACCESS_KEY = "real-env-key";
    // A poisoned DB row would win under the old DB-first logic; it must be ignored.
    findUnique.mockResolvedValue({ key: "BEDROCK_SECRET_ACCESS_KEY", value: "attacker-key", isSecret: false });

    const val = await getAppConfig("BEDROCK_SECRET_ACCESS_KEY");

    expect(val).toBe("real-env-key");
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("env-only key with unset env → null (still no DB read)", async () => {
    delete process.env.BEDROCK_ACCESS_KEY_ID;
    const val = await getAppConfig("BEDROCK_ACCESS_KEY_ID");
    expect(val).toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("retired MODEL_TIER is ignored even when a legacy row exists", async () => {
    findUnique.mockResolvedValue({ key: "MODEL_TIER", value: "Free", isSecret: false });
    const val = await getAppConfig("MODEL_TIER");
    expect(val).toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("normal key falls back to env when no row exists", async () => {
    findUnique.mockResolvedValue(null);
    process.env.EXAMPLE_PLATFORM_CONFIG = "enabled";
    const val = await getAppConfig("EXAMPLE_PLATFORM_CONFIG");
    expect(val).toBe("enabled");
  });
});

describe("setAppConfig", () => {
  it("THROWS for an env-only key and never writes the DB", async () => {
    await expect(setAppConfig("BEDROCK_SECRET_ACCESS_KEY", "x")).rejects.toThrow(
      /environment-managed/
    );
    expect(upsert).not.toHaveBeenCalled();
  });

  it.each(["GEMINI_API_KEY", "OPENROUTER_API_KEY"])(
    "keeps retired key %s blocked against legacy AppConfig rows",
    async (key) => {
      await expect(setAppConfig(key, "x")).rejects.toThrow(/environment-managed/);
      expect(upsert).not.toHaveBeenCalled();
    }
  );

  it("rejects the retired MODEL_TIER control without writing", async () => {
    await expect(setAppConfig("MODEL_TIER", "Free", false)).rejects.toThrow(/retired/);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("keeps the ACC-1 cutover switch release-operator-only", async () => {
    expect([...OPERATOR_ONLY_CONFIG_KEYS]).toEqual([ACC1_CANONICAL_WRITES_KEY]);
    await expect(setAppConfig(ACC1_CANONICAL_WRITES_KEY, "enabled"))
      .rejects.toThrow(/operator-managed/);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("does not throw for an ordinary platform key", async () => {
    upsert.mockResolvedValue({ key: "EXAMPLE_PLATFORM_CONFIG", value: "enabled", isSecret: true });
    await expect(setAppConfig("EXAMPLE_PLATFORM_CONFIG", "enabled", true)).resolves.toBeDefined();
    expect(upsert).toHaveBeenCalledTimes(1);
  });
});
