import { describe, it, expect, vi, beforeEach } from "vitest";

// Fix the owner env-set BEFORE the module is imported. allowlist.ts captures its
// ALLOWED Set at module-load (module scope), and ES `import` is HOISTED above
// plain statements — so a top-level vi.stubEnv would run too late. vi.hoisted
// runs before the hoisted imports, so it's set in time. (`.env.local` may have
// sourced a real ALLOWED_TELEGRAM_IDS into the shell; this overrides it.)
vi.hoisted(() => {
  process.env.ALLOWED_TELEGRAM_IDS = "1001";
});

// Mock prisma: resolveOrg (org-context) reads @/lib/db.telegramUser.findUnique.
const findUnique = vi.fn();
vi.mock("@/lib/db", () => ({
  default: { telegramUser: { findUnique: (...a: unknown[]) => findUnique(...a) } },
}));

import { allowlist } from "./allowlist";

/** Build a ctx double + a `next` spy. update shape picks the gate branch. */
function makeCtx(opts: {
  fromId?: number;
  text?: string;
  callbackQuery?: boolean;
  document?: boolean;
}) {
  const next = vi.fn(async () => {});
  const reply = vi.fn<(text: string) => Promise<void>>(async () => {});
  const ctx: Record<string, unknown> = {
    from: opts.fromId === undefined ? undefined : { id: opts.fromId },
    reply,
  };
  if (opts.text !== undefined) ctx.message = { text: opts.text };
  if (opts.document) ctx.message = { document: { file_id: "f" } };
  if (opts.callbackQuery) ctx.callbackQuery = { id: "cb", data: "paid:x" };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { ctx: ctx as any, next, reply };
}

beforeEach(() => findUnique.mockReset());

describe("allowlist — owner env id (full surface)", () => {
  it("owner env id resolves org and calls next() for ANY update type", async () => {
    // resolveOrg's lookup: no row → LEGACY_ORG_ID fallback (owner backward-compat).
    findUnique.mockResolvedValue(null);
    const { ctx, next } = makeCtx({ fromId: 1001, text: "/report" });
    await allowlist(ctx, next);
    expect(next).toHaveBeenCalledOnce();
    expect(ctx.tgRole).toBe("owner");
    expect(ctx.orgId).toBe("org_default");
  });

  it("owner env id: a document upload still passes (owner ingestion unaffected)", async () => {
    findUnique.mockResolvedValue({ orgId: "org_carrierX" });
    const { ctx, next } = makeCtx({ fromId: 1001, document: true });
    await allowlist(ctx, next);
    expect(next).toHaveBeenCalledOnce();
    expect(ctx.orgId).toBe("org_carrierX");
  });
});

describe("allowlist — non-owner ids (fail closed, env is the sole gate)", () => {
  it("unknown id not in the env set → Not authorized, no next", async () => {
    const { ctx, next, reply } = makeCtx({ fromId: 9999, text: "/report" });
    await allowlist(ctx, next);
    expect(next).not.toHaveBeenCalled();
    expect(reply.mock.calls[0][0]).toMatch(/Not authorized/i);
  });

  it("a driver-mapped TelegramUser id (not in env) gets NO owner access here (drivers live on the driver bot)", async () => {
    // Even if a TelegramUser row exists, the owner bot gates ONLY on the env set —
    // the row is never consulted for access. A non-env id is refused.
    const { ctx, next, reply } = makeCtx({ fromId: 2002, text: "/start" });
    await allowlist(ctx, next);
    expect(next).not.toHaveBeenCalled();
    expect(reply.mock.calls[0][0]).toMatch(/Not authorized/i);
    // The owner bot never even looks up the row for authorization.
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("no sender id → refused, no reply, no next (fail closed)", async () => {
    const { ctx, next, reply } = makeCtx({ text: "/start" });
    await allowlist(ctx, next);
    expect(next).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });
});
