/**
 * canonicalLoadStatus guards the bot's UPDATE_STATUS path: the LLM emits a loose
 * status phrase ("in transit", "delivered.", wrong case) and we must map it to a
 * canonical Load status BEFORE the write — or the Load_status_check DB constraint
 * throws mid-bot. These pin the mapping + the refuse-on-garbage behavior.
 */
import { describe, it, expect } from "vitest";
import { canonicalLoadStatus } from "@/lib/telegram/intents";

describe("canonicalLoadStatus", () => {
  it("maps exact canonical values to themselves", () => {
    expect(canonicalLoadStatus("Pending")).toBe("Pending");
    expect(canonicalLoadStatus("InTransit")).toBe("InTransit");
    expect(canonicalLoadStatus("Delivered")).toBe("Delivered");
    expect(canonicalLoadStatus("Cancelled")).toBe("Cancelled");
  });
  it("normalizes case + spacing the LLM tends to produce", () => {
    expect(canonicalLoadStatus("in transit")).toBe("InTransit");
    expect(canonicalLoadStatus("in-transit")).toBe("InTransit");
    expect(canonicalLoadStatus("IN TRANSIT")).toBe("InTransit");
    expect(canonicalLoadStatus("delivered")).toBe("Delivered");
    expect(canonicalLoadStatus("  Delivered  ")).toBe("Delivered");
  });
  it("accepts the common US/UK + verb variants", () => {
    expect(canonicalLoadStatus("canceled")).toBe("Cancelled"); // US spelling
    expect(canonicalLoadStatus("cancelled")).toBe("Cancelled");
    expect(canonicalLoadStatus("delivery")).toBe("Delivered");
    expect(canonicalLoadStatus("transit")).toBe("InTransit");
  });
  it("returns null for anything that isn't a real status (so the bot refuses)", () => {
    expect(canonicalLoadStatus("invoiced")).toBeNull();
    expect(canonicalLoadStatus("paid")).toBeNull();
    expect(canonicalLoadStatus("blah")).toBeNull();
    expect(canonicalLoadStatus("")).toBeNull();
  });
});
