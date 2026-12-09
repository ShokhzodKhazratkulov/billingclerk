import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const files = [
  "src/lib/trips/opportunity-watch-contract.ts",
  "src/lib/trips/opportunity-watch-plan.ts",
  "src/lib/trips/opportunity-watch-server.ts",
  "src/lib/trips/opportunity-watch-accept-server.ts",
  "src/lib/trips/opportunity-watch-schedule.ts",
  "src/lib/trips/opportunity-watch-runner.ts",
  "src/lib/trips/opportunity-watch-sweep.ts",
  "src/lib/trips/opportunity-watch-hook.ts",
];
const sources = files.map((file) => ({
  file,
  source: readFileSync(resolve(process.cwd(), file), "utf8"),
}));

describe("Trip opportunity watch boundaries", () => {
  it("uses deterministic Haulspan + Mapbox facts without AI or external delivery", () => {
    for (const { file, source } of sources) {
      expect(source, file).not.toMatch(/openrouter|bedrock|langgraph/i);
      expect(source, file).not.toMatch(/gmail|resend|sendEmail|pushNotification/i);
    }
  });

  it("keeps the client contract on the zero-server side", () => {
    const contract = sources.find(({ file }) => file.endsWith("contract.ts"))?.source;
    expect(contract).toBeDefined();
    expect(contract).not.toMatch(/server-only|@\/lib\/db|withOrg|Prisma/);
  });

  it("wires production cadence through the existing tick registry", () => {
    const registrations = readFileSync(
      resolve(process.cwd(), "src/lib/inbox/tick-registrations.ts"),
      "utf8"
    );
    expect(registrations).toContain('import "@/lib/trips/opportunity-watch-hook"');
    const hook = sources.find(({ file }) =>
      file.endsWith("opportunity-watch-hook.ts")
    )?.source;
    expect(hook).toContain("TRIP_OPPORTUNITY_WATCH_HOOK_MAX_WATCHES = 10");
    expect(hook).toContain(
      "maxWatches: TRIP_OPPORTUNITY_WATCH_HOOK_MAX_WATCHES"
    );
    expect(hook).not.toContain("maxWatches: 1");
  });
});
