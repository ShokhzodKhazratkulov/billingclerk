import { describe, expect, it } from "vitest";
import { inboxEntityLabel, inboxKindPresentation } from "./presentation";

describe("pipeline alarm presentation", () => {
  it("distinguishes the two live system alerts before review", () => {
    const billing = inboxKindPresentation("pipeline_alarm", "agent_run.ar-collections");
    const gmail = inboxKindPresentation("pipeline_alarm", "capability.gmail");
    expect(billing.title).toContain("Collections");
    expect(gmail.title).toContain("Gmail");
    expect(billing.title).not.toBe(gmail.title);
    expect(inboxEntityLabel("PipelineStream", "agent_run.ar-collections"))
      .not.toBe(inboxEntityLabel("PipelineStream", "capability.gmail"));
  });

  it("does not expose an unknown internal stream key as operator copy", () => {
    for (const key of ["secret.internal_stream_key", "__proto__"]) {
      expect(inboxKindPresentation("pipeline_alarm", key).title).not.toContain(key);
      expect(inboxEntityLabel("PipelineStream", key)).toBe("System check");
    }
  });
});
