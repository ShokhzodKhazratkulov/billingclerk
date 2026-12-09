import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  enabled: vi.fn(() => true),
  findTargets: vi.fn(),
  runGraph: vi.fn(),
}));

vi.mock("./intelligence", () => ({
  inboxIntelligenceEnabled: mocks.enabled,
  findInboxIntelligenceTargetIds: mocks.findTargets,
  INBOX_INTELLIGENCE_MAX_TARGETS: 4,
  INBOX_INTELLIGENCE_TIMEOUT_MS: 8_000,
}));

vi.mock("@/lib/graph/graphs/enrich", () => ({
  runInboxEnrichGraph: mocks.runGraph,
}));

beforeEach(() => {
  vi.resetModules();
  mocks.enabled.mockReset();
  mocks.enabled.mockReturnValue(true);
  mocks.findTargets.mockReset();
  mocks.findTargets.mockResolvedValue([]);
  mocks.runGraph.mockReset();
  mocks.runGraph.mockResolvedValue({
    threadId: "v1.0.0|org:org-1|g:enrich|k:item:item-1",
    status: "persisted",
    persisted: true,
  });
});

describe("Inbox AI LangGraph tick wiring", () => {
  it("registers one bounded hook and invokes enrich@v1 for every selected card", async () => {
    mocks.findTargets.mockResolvedValue(["item-1", "item-2"]);

    const { inboxTickHooks } = await import("./tick-hooks");
    await import("./intelligence-hook");

    const hooks = inboxTickHooks();
    const hook = hooks.find((candidate) => candidate.name === "inbox-ai-enrichment");
    expect(hook).toBeDefined();

    const now = new Date("2026-08-19T12:00:00.000Z");
    await hook?.run({ orgId: "org-1", now, remainingMs: 12_000 });

    expect(mocks.findTargets).toHaveBeenCalledWith("org-1", 4);
    expect(mocks.runGraph).toHaveBeenCalledTimes(2);
    expect(mocks.runGraph).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ orgId: "org-1", itemId: "item-1", now })
    );
    expect(mocks.runGraph).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ orgId: "org-1", itemId: "item-2", now })
    );
  });

  it("does not select cards or invoke LangGraph when AI triage is disabled", async () => {
    mocks.enabled.mockReturnValue(false);

    const { inboxTickHooks } = await import("./tick-hooks");
    await import("./intelligence-hook");

    const hook = inboxTickHooks().find(
      (candidate) => candidate.name === "inbox-ai-enrichment"
    );
    await hook?.run({
      orgId: "org-1",
      now: new Date("2026-08-19T12:00:00.000Z"),
      remainingMs: 12_000,
    });

    expect(mocks.findTargets).not.toHaveBeenCalled();
    expect(mocks.runGraph).not.toHaveBeenCalled();
  });
});
