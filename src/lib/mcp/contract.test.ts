import { describe, expect, it } from "vitest";
import { z } from "zod";
import { assertValidMcpOutputAllowlist } from "./envelope";
import {
  MCP_LIST_TOTALS_INSTRUCTION,
  MCP_TOOL_DEFINITIONS,
  defineMcpTool,
  type McpToolDefinition,
} from "./registry";

const LIST_ENVELOPE_FIELDS = [
  "returned",
  "totalCount",
  "truncated",
  "asOf",
  "deepLink",
] as const;
const FREE_TEXT_TOOLS = new Set(["find_load", "propose_action"]);

function hasPathOrChild(tool: McpToolDefinition, path: string): boolean {
  return tool.outputAllowlist.some(
    (candidate) => candidate === path || candidate.startsWith(`${path}.`)
  );
}

function contractIssues(tools: readonly McpToolDefinition[]): string[] {
  const issues: string[] = [];
  const names = new Set<string>();

  for (const tool of tools) {
    if (names.has(tool.name)) issues.push(`${tool.name}: duplicate name`);
    names.add(tool.name);

    if (!(tool.inputSchema instanceof z.ZodType)) {
      issues.push(`${tool.name}: inputSchema is not Zod`);
    }
    if (tool.outputAllowlist.length === 0) {
      issues.push(`${tool.name}: output allowlist is empty`);
    }
    try {
      assertValidMcpOutputAllowlist(tool.outputAllowlist);
    } catch (error) {
      issues.push(
        `${tool.name}: ${error instanceof Error ? error.message : "invalid output allowlist"}`
      );
    }
    if (tool.auditAction !== `mcp.${tool.name}`) {
      issues.push(`${tool.name}: audit action is not pinned to its name`);
    }
    if (tool.minRole.length === 0) {
      issues.push(`${tool.name}: minRole is empty`);
    }
    if (tool.acceptsFreeText && !FREE_TEXT_TOOLS.has(tool.name)) {
      issues.push(`${tool.name}: free text is not approved`);
    }
    if (FREE_TEXT_TOOLS.has(tool.name) && !tool.acceptsFreeText) {
      issues.push(`${tool.name}: must declare acceptsFreeText`);
    }
    if (tool.kind === "list") {
      if (!tool.description.includes(MCP_LIST_TOTALS_INSTRUCTION)) {
        issues.push(`${tool.name}: list description lacks totals instruction`);
      }
      if (!hasPathOrChild(tool, "items") || !hasPathOrChild(tool, "totals")) {
        issues.push(`${tool.name}: list allowlist lacks items/totals`);
      }
      for (const field of LIST_ENVELOPE_FIELDS) {
        if (!tool.outputAllowlist.includes(field)) {
          issues.push(`${tool.name}: list allowlist lacks ${field}`);
        }
      }
    }

  }
  return issues;
}

function fixture(
  overrides: Partial<McpToolDefinition> = {}
): McpToolDefinition {
  const definition = defineMcpTool({
    name: "fixture_list",
    title: "Fixture list",
    kind: "list",
    description: `A fixture. ${MCP_LIST_TOTALS_INSTRUCTION}`,
    inputSchema: z.object({}).strict(),
    outputAllowlist: [
      "items.id",
      "items.grossCents",
      "items.grossFormatted",
      "returned",
      "totalCount",
      "truncated",
      "totals.grossCents",
      "totals.grossFormatted",
      "asOf",
      "deepLink",
    ],
    auditAction: "mcp.fixture_list",
    minRole: ["owner", "admin", "accountant"],
    acceptsFreeText: false,
    handler: async () => ({
      items: [],
      returned: 0,
      totalCount: 0,
      truncated: false,
      totals: { grossCents: 0, grossFormatted: "$0.00" },
      asOf: "2026-08-03T12:00:00Z",
      deepLink: "https://haulspan.app/loads",
    }),
  } as Parameters<typeof defineMcpTool>[0]);
  // Deliberately apply invalid overrides after definition so contractIssues can
  // regression-test malformed third-party definitions even though production
  // defineMcpTool now rejects them immediately.
  return { ...definition, ...overrides };
}

describe("MCP registry contract", () => {
  it("holds for every production tool", () => {
    expect(contractIssues(MCP_TOOL_DEFINITIONS)).toEqual([]);
  });

  it("exposes the approved TMS tools with pinned roles and safety metadata", () => {
    expect(MCP_TOOL_DEFINITIONS.map((tool) => tool.name)).toEqual([
      "get_access_context",
      "find_load",
      "get_load_packet",
      "preview_billing_audit",
      "get_cash_position",
      "get_chase_list",
      "get_morning_brief",
      "get_broker_dossier",
      "list_pending_proposals",
      "propose_action",
      "decide_proposal",
    ]);

    const rolesByTool: Record<string, readonly string[]> = {
      get_access_context: [
        "owner",
        "admin",
        "dispatcher",
        "accountant",
        "driver",
        "readonly",
      ],
      find_load: ["owner", "admin", "dispatcher", "accountant"],
      get_load_packet: ["owner", "admin", "accountant"],
      preview_billing_audit: ["owner", "admin", "accountant"],
      get_cash_position: ["owner", "admin", "accountant"],
      get_chase_list: ["owner", "admin", "accountant"],
      get_morning_brief: ["owner", "admin", "accountant"],
      get_broker_dossier: ["owner", "admin", "accountant"],
      list_pending_proposals: ["owner", "admin", "accountant"],
      propose_action: ["owner", "admin"],
      decide_proposal: ["owner", "admin"],
    };

    for (const tool of MCP_TOOL_DEFINITIONS) {
      expect(tool.minRole).toEqual(rolesByTool[tool.name]);
      const expectedAnnotations =
        tool.kind !== "write"
          ? {
              readOnlyHint: true,
              destructiveHint: false,
              idempotentHint: true,
              openWorldHint: false,
            }
          : tool.requiredCapability === "propose"
            ? {
                readOnlyHint: false,
                destructiveHint: false,
                idempotentHint: true,
                openWorldHint: false,
              }
            : {
                readOnlyHint: false,
                destructiveHint: true,
                idempotentHint: true,
                openWorldHint: true,
              };
      expect(tool.annotations).toMatchObject(expectedAnnotations);
      expect(tool.acceptsFreeText).toBe(FREE_TEXT_TOOLS.has(tool.name));
    }
  });

  it("pins complete nested list envelopes on both detail tools", () => {
    const nestedLists: Record<string, readonly string[]> = {
      get_load_packet: [
        "item.documents",
        "item.paymentEvidence",
        "item.emailMetadata",
        "item.inspections",
      ],
      get_broker_dossier: ["item.openLoads", "item.paymentHistory"],
    };
    for (const [toolName, roots] of Object.entries(nestedLists)) {
      const tool = MCP_TOOL_DEFINITIONS.find(
        (candidate) => candidate.name === toolName
      );
      expect(tool, `${toolName} must be registered`).toBeDefined();
      for (const root of roots) {
        expect(tool?.outputAllowlist).toContain(`${root}.returned`);
        expect(tool?.outputAllowlist).toContain(`${root}.totalCount`);
        expect(tool?.outputAllowlist).toContain(`${root}.truncated`);
        expect(
          tool?.outputAllowlist.some((path) =>
            path.startsWith(`${root}.totals.`)
          )
        ).toBe(true);
      }
    }
  });

  it("pins the full list envelope, totals instruction, and money siblings", () => {
    expect(contractIssues([fixture()])).toEqual([]);

    const broken = fixture({
      description: "A list without arithmetic guidance.",
      outputAllowlist: [
        "items.id",
        "items.grossCents",
        "returned",
        "totalCount",
        "truncated",
        "totals.grossCents",
        "asOf",
        "deepLink",
      ],
    });
    const issues = contractIssues([broken]).join("\n");
    expect(issues).toContain("totals instruction");
    expect(issues).toContain(
      "items.grossCents requires items.grossFormatted"
    );
    expect(issues).toContain(
      "totals.grossCents requires totals.grossFormatted"
    );
  });

  it("allows free text only on the explicitly approved tools", () => {
    expect(contractIssues([fixture({ acceptsFreeText: true })])).toContain(
      "fixture_list: free text is not approved"
    );
  });

  it("rejects flattened and nested bodies, storage keys, bank refs, and driver PII", () => {
    const unsafe = fixture({
      outputAllowlist: [
        ...fixture().outputAllowlist,
        "items.rawEmailBody",
        "items.source.documentKey",
        "items.payment.details.reference",
        "items.driver.contact.phone",
      ],
    });
    const issues = contractIssues([unsafe]).join("\n");
    expect(issues).toContain("forbidden output path items.rawEmailBody");
    expect(issues).toContain("forbidden output path items.source.documentKey");
    expect(issues).toContain(
      "forbidden output path items.payment.details.reference"
    );
    expect(issues).toContain(
      "forbidden output path items.driver.contact.phone"
    );
  });

  it("does not confuse driver-pay money with driver PII", () => {
    expect(
      contractIssues([
        fixture({
          outputAllowlist: [
            ...fixture().outputAllowlist,
            "items.driverPayCents",
            "items.driverPayFormatted",
          ],
        }),
      ])
    ).toEqual([]);
  });
});
