import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  new URL(
    "../../../prisma/migrations/20260719170000_gmail_mailbox_preferences/migration.sql",
    import.meta.url
  ),
  "utf8"
);

describe("Gmail mailbox preferences migration", () => {
  it("preserves existing intake behavior and constrains every enum", () => {
    expect(migration).toContain(
      '"intakeMode" TEXT NOT NULL DEFAULT \'AllExcept\''
    );
    expect(migration).toContain(
      '"intakeLabelIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]'
    );
    expect(migration).toContain(
      "\"intakeMode\" IN ('AllExcept', 'OnlySelected')"
    );
    expect(migration).toContain(
      "\"sendConfirmationMode\" IN ('Never', 'Replies', 'Always')"
    );
    expect(migration).toContain(
      "\"replyCcMode\" IN ('Never', 'Ask', 'Always')"
    );
    expect(migration).toContain(
      'CHECK (cardinality("intakeLabelIds") <= 100)'
    );
  });
});
