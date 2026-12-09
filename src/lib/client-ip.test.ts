import { describe, expect, it } from "vitest";
import { clientIp } from "./client-ip";

function requestWith(header: string | null) {
  return { headers: { get: (name: string) => (name === "x-forwarded-for" ? header : null) } };
}

describe("clientIp", () => {
  it("passes a single IP through unchanged", () => {
    expect(clientIp(requestWith("1.2.3.4"))).toBe("1.2.3.4");
  });

  it("takes the first hop of a comma chain, trimmed", () => {
    expect(clientIp(requestWith(" 1.2.3.4 , 10.0.0.1, 172.16.0.1"))).toBe("1.2.3.4");
  });

  it("returns undefined when the header is missing", () => {
    expect(clientIp(requestWith(null))).toBeUndefined();
  });

  it("drops garbage values", () => {
    expect(clientIp(requestWith("<script>"))).toBeUndefined();
    expect(clientIp(requestWith("x".repeat(60)))).toBeUndefined();
  });

  it("passes an IPv6 literal through", () => {
    expect(clientIp(requestWith("2001:db8::8a2e:370:7334"))).toBe("2001:db8::8a2e:370:7334");
  });
});
