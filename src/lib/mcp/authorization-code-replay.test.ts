import { beforeEach, describe, expect, it, vi } from "vitest";
import { withMcpAuth } from "better-auth/plugins";
import {
  createFixture,
  ORIGIN,
  postJson,
  prepareFixtureAuthorizationCode,
} from "./authorize-hook.test-fixture";

const mocks = vi.hoisted(() => ({ captureError: vi.fn() }));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));

beforeEach(() => vi.clearAllMocks());

describe("MCP authorization-code replay containment", () => {
  it("requires valid PKCE before revoking and contains replay after code expiry", async () => {
    const fixture = createFixture();
    const prepared = await prepareFixtureAuthorizationCode(fixture);
    const exchange = await postJson(
      fixture.handler,
      "/mcp/token",
      prepared.exchangeBody
    );
    expect(exchange.status).toBe(200);
    const issued = (await exchange.json()) as { access_token: string };

    for (const [invalidBinding, expectedStatus] of [
      [{ client_id: "attacker-client" }, 401],
      [{ redirect_uri: "https://attacker.example/callback" }, 400],
      [{ code_verifier: "a".repeat(43) }, 400],
    ] as const) {
      const invalidReplay = await postJson(fixture.handler, "/mcp/token", {
        ...prepared.exchangeBody,
        ...invalidBinding,
      });
      expect(invalidReplay.status).toBe(expectedStatus);
      expect(fixture.liveGrantIds.has("grant-1")).toBe(true);
      expect(fixture.db.oauthAccessToken).toHaveLength(1);
    }

    const binding = fixture.db.mcpAuthorizationCode.at(-1);
    if (!binding) throw new Error("Authorization-code binding is missing");
    binding.expiresAt = new Date(0);
    const validReplay = await postJson(
      fixture.handler,
      "/mcp/token",
      prepared.exchangeBody
    );
    expect(validReplay.status).toBe(400);
    expect(fixture.liveGrantIds.has("grant-1")).toBe(false);
    expect(fixture.db.oauthAccessToken).toHaveLength(0);

    const protectedHandler = withMcpAuth(fixture.auth, async () =>
      Response.json({ ok: true })
    );
    const useIssuedToken = await protectedHandler(
      new Request(`${ORIGIN}/api/mcp`, {
        headers: { authorization: `Bearer ${issued.access_token}` },
      })
    );
    expect(useIssuedToken.status).toBe(401);
  });

  it("does not treat an unclaimed binding with a missing Verification as replay", async () => {
    const fixture = createFixture();
    const prepared = await prepareFixtureAuthorizationCode(fixture);

    const unknown = await postJson(fixture.handler, "/mcp/token", {
      ...prepared.exchangeBody,
      code: "unknown-authorization-code",
    });
    expect(unknown.status).toBe(401);
    expect(fixture.liveGrantIds.has("grant-1")).toBe(true);

    fixture.db.verification.splice(0);

    const unavailable = await postJson(
      fixture.handler,
      "/mcp/token",
      prepared.exchangeBody
    );
    expect(unavailable.status).toBe(400);
    expect(fixture.liveGrantIds.has("grant-1")).toBe(true);
    expect(fixture.db.oauthAccessToken).toHaveLength(0);
    expect(mocks.captureError).toHaveBeenCalledOnce();

    const binding = fixture.db.mcpAuthorizationCode.at(-1);
    if (!binding) throw new Error("Authorization-code binding is missing");
    binding.expiresAt = new Date(0);
    const expired = await postJson(
      fixture.handler,
      "/mcp/token",
      prepared.exchangeBody
    );
    expect(expired.status).toBe(400);
    expect(fixture.liveGrantIds.has("grant-1")).toBe(true);
  });

  it("reports malformed stored code state as an invariant failure", async () => {
    const fixture = createFixture();
    const prepared = await prepareFixtureAuthorizationCode(fixture);
    const stored = fixture.db.verification.find(
      (row) => row.identifier === prepared.exchangeBody.code
    );
    if (!stored) throw new Error("Authorization-code Verification is missing");
    stored.value = "not-json";

    const response = await postJson(
      fixture.handler,
      "/mcp/token",
      prepared.exchangeBody
    );
    expect(response.status).toBe(400);
    expect(fixture.liveGrantIds.has("grant-1")).toBe(true);
    expect(mocks.captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        scope: "better-auth.mcp.authorization-code-invariant",
        extra: expect.objectContaining({
          grantId: "grant-1",
          bindingPresent: true,
        }),
      })
    );
  });
});
