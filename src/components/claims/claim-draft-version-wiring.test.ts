import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (name: string) =>
  fs.readFileSync(path.join(process.cwd(), "src/components/claims", name), "utf8");

describe("claim retained drafts keep their originating optimistic-lock version", () => {
  it("fences claim fields and approve/void dialogs", () => {
    const source = read("claim-detail.tsx");
    const fields = source.slice(source.indexOf("function FieldsForm"));

    expect(fields).toContain("useVersionedDraft(claim.version, serverForm)");
    expect(fields).toContain("expectedVersion: draft.expectedVersion");
    expect(fields).not.toContain("expectedVersion: claim.version");
    expect(source).toContain("setDialog({ kind: to, expectedVersion: claim.version })");
    expect(source).toContain("dialog.expectedVersion");
  });

  it("fences mark selection, estimate/vendor edits and the open file picker", () => {
    const source = read("claim-evidence-section.tsx");
    const details = source.slice(source.indexOf("function LinkDetails"));

    expect(source).toContain("expectedVersion: selection.expectedVersion");
    expect(details).toContain("expectedVersion: draft.expectedVersion");
    expect(details).toContain("uploadVersionRef.current = claim.version");
    expect(details).toContain("const expectedVersion = uploadVersionRef.current ?? claim.version");
    expect(details).not.toMatch(/detail\.mutate\(\{ expectedVersion: claim\.version/);
    expect(details).not.toMatch(/upload\.mutate\(\{ expectedVersion: claim\.version/);
  });

  it("fences add-cost and void-with-reason drafts", () => {
    const source = read("claim-costs-table.tsx");

    expect(source).toContain("expectedVersion: addDraft.expectedVersion");
    expect(source).toContain("expectedVersion: voidTarget.expectedVersion");
    expect(source).toContain('setVoidReason(""); setVoidTarget({ costId: k.id, expectedVersion: claim.version });');
    expect(source).not.toMatch(/add\.mutate\(\s*\{ expectedVersion: claim\.version/);
    expect(source).not.toMatch(/voidCost\.mutate\(\{ expectedVersion: claim\.version/);
  });

  it("attaches by a fetched human ACC number and supports an explicit clear", () => {
    const source = read("claim-detail.tsx");
    const fields = source.slice(source.indexOf("function FieldsForm"));

    expect(fields).toContain("loadId: claim.loadId");
    expect(fields).toContain("row.loadId === claim.loadId");
    expect(fields).toContain("row.accidentNumber");
    expect(fields).toContain('value === "__none__" ? null : value');
    expect(fields).toContain("accidentId: form.accidentId");
    expect(fields).not.toMatch(/<Input[^>]+accidentId/);
  });
});
