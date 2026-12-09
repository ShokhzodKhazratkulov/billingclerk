import { describe, expect, it } from "vitest";
import {
  RECON_ADJUDICATION_MAX_WALL_MS,
  reconAdjudicationDeadline,
} from "./run";

describe("reconAdjudicationDeadline", () => {
  it("always installs the agent's hard aggregate OpenRouter ceiling", () => {
    expect(reconAdjudicationDeadline(1_000)).toBe(
      1_000 + RECON_ADJUDICATION_MAX_WALL_MS
    );
  });

  it("honors a tighter caller deadline and refuses a looser one", () => {
    expect(reconAdjudicationDeadline(1_000, 5_000)).toBe(5_000);
    expect(reconAdjudicationDeadline(1_000, 99_000)).toBe(
      1_000 + RECON_ADJUDICATION_MAX_WALL_MS
    );
  });
});
