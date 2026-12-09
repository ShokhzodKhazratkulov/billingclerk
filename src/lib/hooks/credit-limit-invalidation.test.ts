import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function source(file: string): string {
  return readFileSync(join(process.cwd(), file), "utf8");
}

describe("ACC-10 credit-exposure cache coherence", () => {
  it("refreshes credit facts after every client-side customer mutation", () => {
    const customerHooks = source("src/lib/hooks/use-customers.ts");
    const invalidations = customerHooks.match(
      /invalidateQueries\(\{ queryKey: customerCreditKeyRoot \}\)/g,
    );
    expect(invalidations).toHaveLength(3);
  });

  it("refreshes credit facts after load create, update, delete, and failed optimistic updates", () => {
    const loadHooks = source("src/lib/hooks/use-loads.ts");
    const invalidations = loadHooks.match(
      /invalidateQueries\(\{ queryKey: customerCreditKeyRoot \}\)/g,
    );
    expect(invalidations).toHaveLength(4);
  });

  it("keeps all credit query keys in a zero-server-import module", () => {
    const keys = source("src/lib/hooks/credit-limit-keys.ts");
    expect(keys).not.toMatch(/^import\s/m);
  });
});
