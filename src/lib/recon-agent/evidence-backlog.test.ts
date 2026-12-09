import { describe, expect, it } from "vitest";
import { domainOf } from "./evidence-backlog";

describe("domainOf", () => {
  it("extracts and lowercases the sending domain", () => {
    expect(domainOf("mollye.tatom@ACERTUSdelivers.com")).toBe("acertusdelivers.com");
    expect(domainOf("billing@syngin.com")).toBe("syngin.com");
  });

  it("falls back to (unknown) for null, missing '@', or an empty domain", () => {
    expect(domainOf(null)).toBe("(unknown)");
    expect(domainOf("not-an-email")).toBe("(unknown)");
    expect(domainOf("user@")).toBe("(unknown)");
  });
});
