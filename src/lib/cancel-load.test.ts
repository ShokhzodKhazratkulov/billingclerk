import { describe, expect, it, vi } from "vitest";
import { applyStatusChange, cancelLoadConfirmCopy } from "./cancel-load";

describe("cancel load confirmation", () => {
  it("names the load and states that billing stops", () => {
    const copy = cancelLoadConfirmCopy("ABC-123");
    expect(copy.title).toContain("ABC-123");
    expect(copy.body.toLowerCase()).toContain("billing");
    expect(copy.body.toLowerCase()).toContain("stops");
  });

  it("blocks cancellation on reject and applies it on accept", async () => {
    const onChange = vi.fn();
    expect(await applyStatusChange("Cancelled", "BC-42", vi.fn(async () => false), onChange)).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    expect(await applyStatusChange("Cancelled", "BC-42", vi.fn(async () => true), onChange)).toBe(true);
    expect(onChange).toHaveBeenCalledWith("Cancelled");
  });
});
