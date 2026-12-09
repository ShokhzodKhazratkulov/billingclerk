import { describe, expect, it } from "vitest";
import {
  acceptVersionedDraft,
  createVersionedDraft,
  editVersionedDraft,
  versionedDraftExpectedVersion,
  versionedDraftValue,
} from "./use-versioned-draft";

describe("versioned draft optimistic-lock fence", () => {
  it("keeps a v7 local edit bound to v7 after the server refetches v8", () => {
    const clean = createVersionedDraft(7, { cents: "100.00" });
    const edited = editVersionedDraft(
      clean,
      7,
      { cents: "100.00" },
      (value) => ({ ...value, cents: "125.00" })
    );

    expect(versionedDraftValue(edited, 8, { cents: "200.00" })).toEqual({
      cents: "125.00",
    });
    expect(versionedDraftExpectedVersion(edited, 8)).toBe(7);
  });

  it("rebases a pristine editor before its first edit", () => {
    const clean = createVersionedDraft(7, { vendor: "Old" });
    const edited = editVersionedDraft(
      clean,
      8,
      { vendor: "Concurrent" },
      (value) => ({ ...value, vendor: "Mine" })
    );

    expect(edited).toEqual({
      baseVersion: 8,
      value: { vendor: "Mine" },
      dirty: true,
    });
  });

  it("holds an acknowledged v9 value until the invalidated query catches up", () => {
    const accepted = acceptVersionedDraft(9, { amount: "" });

    expect(versionedDraftValue(accepted, 8, { amount: "500" })).toEqual({
      amount: "",
    });
    expect(versionedDraftExpectedVersion(accepted, 8)).toBe(9);
    expect(versionedDraftValue(accepted, 9, { amount: "500" })).toEqual({
      amount: "500",
    });
  });
});
