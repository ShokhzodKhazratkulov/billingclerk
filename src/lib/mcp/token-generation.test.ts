import { describe, expect, it } from "vitest";
import {
  mcpTokenGrantIdForAdapter,
  setMcpTokenGrantId,
  withMcpTokenGenerationScope,
} from "./token-generation";

describe("MCP token generation context", () => {
  it("keeps concurrent OAuth requests bound to their own grant", async () => {
    let arrived = 0;
    let release: (() => void) | undefined;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });

    const request = (grantId: string) =>
      withMcpTokenGenerationScope(async () => {
        setMcpTokenGrantId(grantId);
        arrived += 1;
        if (arrived === 2) release?.();
        await barrier;
        await Promise.resolve();
        return mcpTokenGrantIdForAdapter();
      });

    await expect(
      Promise.all([request("grant-a"), request("grant-b")])
    ).resolves.toEqual(["grant-a", "grant-b"]);
  });

  it("refuses token creation outside a request scope", () => {
    expect(() => mcpTokenGrantIdForAdapter()).toThrow(
      "missing an MCP grant generation"
    );
  });
});
