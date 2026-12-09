import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DRIVER_CONDITIONS,
  OCCURRED_TIME_SOURCE,
  PREVENTABILITIES,
} from "./vocabulary";

const schema = readFileSync(join(process.cwd(), "prisma/schema.prisma"), "utf8");
const migration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260830120000_accident_register/migration.sql"
  ),
  "utf8"
);
function stripSqlComments(sql: string): string {
  let result = "";
  let index = 0;
  let quoted: "'" | '"' | null = null;
  let dollarTag: string | null = null;

  while (index < sql.length) {
    if (dollarTag) {
      if (sql.startsWith(dollarTag, index)) {
        result += dollarTag;
        index += dollarTag.length;
        dollarTag = null;
      } else {
        result += sql[index];
        index += 1;
      }
      continue;
    }

    if (quoted) {
      const character = sql[index];
      result += character;
      index += 1;
      if (character === quoted) {
        if (sql[index] === quoted) {
          result += sql[index];
          index += 1;
        } else {
          quoted = null;
        }
      }
      continue;
    }

    const character = sql[index];
    if (character === "'" || character === '"') {
      quoted = character;
      result += character;
      index += 1;
      continue;
    }

    if (character === "$") {
      const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(
        sql.slice(index)
      )?.[0];
      if (tag) {
        dollarTag = tag;
        result += tag;
        index += tag.length;
        continue;
      }
    }

    if (sql.startsWith("--", index)) {
      result += " ";
      index += 2;
      while (index < sql.length && sql[index] !== "\n") index += 1;
      continue;
    }

    if (sql.startsWith("/*", index)) {
      result += " ";
      index += 2;
      let depth = 1;
      while (index < sql.length && depth > 0) {
        if (sql.startsWith("/*", index)) {
          depth += 1;
          index += 2;
        } else if (sql.startsWith("*/", index)) {
          depth -= 1;
          index += 2;
        } else {
          if (sql[index] === "\n") result += "\n";
          index += 1;
        }
      }
      continue;
    }

    result += character;
    index += 1;
  }

  return result;
}

const executableMigration = stripSqlComments(migration);

function policyCommands(
  sql: string,
  table: "Accident" | "AccidentPoliceReport"
): string[] {
  const policies = [
    ...sql.matchAll(
      new RegExp(
        `CREATE\\s+POLICY\\s+(?:"(?:[^"]|"")*"|[^\\s]+)\\s+ON\\s+(?:public|"public")\\s*\\.\\s*"${table}"([\\s\\S]*?);`,
        "gi"
      )
    ),
  ];
  return policies.map((match) =>
    /\bFOR\s+(SELECT|INSERT|UPDATE|DELETE|ALL)\b/i
      .exec(match[1])?.[1]
      ?.toUpperCase() ?? "ALL"
  );
}

function quotedValues(checkName: string): string[] {
  const start = migration.indexOf(`CONSTRAINT "${checkName}"`);
  expect(start, `${checkName} missing`).toBeGreaterThan(-1);
  const next = migration.indexOf("CONSTRAINT \"", start + 20);
  const block = migration.slice(start, next === -1 ? undefined : next);
  return [...block.matchAll(/'([^']+)'/g)].map((match) => match[1]);
}

describe("Accident schema and migration guards", () => {
  it("owns no money column and uses no Float/Decimal", () => {
    const start = schema.indexOf("model Accident {");
    const end = schema.indexOf("\n}", start);
    const model = schema.slice(start, end);
    expect(model).not.toMatch(
      /^\s*(?:(?:amount|cost|rate|pay|price|total|cents)\w*|\w*(?:Amount|Cost|Rate|Pay|Price|Total|Cents)\w*)\s+(?:Int|Float|Decimal)\b/m
    );
    expect(model).not.toMatch(/\b(?:Float|Decimal)\b/);
  });

  it("declares exactly ten named Accident CHECK constraints", () => {
    expect(
      (migration.match(/CONSTRAINT\s+"Accident_[^"]+_check"/g) ?? [])
        .length
    ).toBe(10);
  });

  it("names the qualifying citation for its CMV-driver recipient at every storage layer", () => {
    const field = "driverReceivedMovingTrafficCitationWithin32Hours";
    expect(schema).toContain(field);
    expect(migration).toContain(`"${field}" BOOLEAN NOT NULL DEFAULT false`);
    expect(migration).toContain(`"${field}" AND ("injuries" > 0 OR "towAway")`);
    expect(schema).not.toContain("movingTrafficCitationWithin32Hours");
    expect(migration).not.toContain("movingTrafficCitationWithin32Hours");
  });

  it("keeps the closed vocabularies and time regex in lockstep", () => {
    expect(quotedValues("Accident_driverCondition_check")).toEqual([
      ...DRIVER_CONDITIONS,
    ]);
    expect(quotedValues("Accident_preventability_check")).toEqual([
      ...PREVENTABILITIES,
    ]);
    expect(migration).toContain(`~ '${OCCURRED_TIME_SOURCE}'`);
  });

  it("uses a full tenant number unique and tenant-composite RESTRICT FKs", () => {
    expect(migration).toContain(
      'CREATE UNIQUE INDEX "Accident_orgId_accidentNumber_key"'
    );
    expect(migration).toContain(
      'CREATE UNIQUE INDEX "Accident_orgId_createRequestId_key"'
    );
    expect(migration).not.toMatch(/accidentNumber[^;]+WHERE\s+"archivedAt"/);
    for (const field of [
      "driverId",
      "truckId",
      "trailerId",
      "tripId",
      "loadId",
      "policeReportVersionId",
    ]) {
      expect(migration).toContain(
        `FOREIGN KEY ("orgId", "${field}")`
      );
    }
    expect((migration.match(/ON DELETE RESTRICT/g) ?? []).length).toBe(8);
  });

  it("retains a tenant-scoped history link for every accident report version", () => {
    expect(schema).toContain("model AccidentPoliceReport {");
    expect(migration).toContain('CREATE TABLE public."AccidentPoliceReport"');
    expect(migration).toContain(
      'FOREIGN KEY ("orgId", "docVersionId") REFERENCES public."ComplianceDocVersion"("orgId", "id")'
    );
    expect(migration).toContain(
      'ALTER TABLE public."AccidentPoliceReport" FORCE ROW LEVEL SECURITY'
    );
    expect(migration).toContain(
      'CREATE POLICY tenant_isolation ON public."AccidentPoliceReport"'
    );
    expect(migration).toContain(
      'CREATE POLICY tenant_insert ON public."AccidentPoliceReport"'
    );
    expect(migration).toContain(
      'REVOKE UPDATE, DELETE ON public."AccidentPoliceReport" FROM rls_app'
    );
  });

  it("makes the register non-deletable and report history append-only at the RLS layer", () => {
    expect(policyCommands(executableMigration, "Accident")).toEqual([
      "SELECT",
      "INSERT",
      "UPDATE",
    ]);
    expect(policyCommands(executableMigration, "AccidentPoliceReport")).toEqual([
      "SELECT",
      "INSERT",
    ]);
    expect(migration).toContain(
      'REVOKE DELETE ON public."Accident" FROM rls_app'
    );
  });

  it("detects forbidden commands even when a policy uses a quoted identifier", () => {
    const mutationProbe = stripSqlComments(`${migration}
      CREATE POLICY "bypass--delete" ON PUBLIC."Accident"
        FOR DELETE USING (true);
      create policy "bypass all" on "public"."AccidentPoliceReport"
        for all using (true) with check (true);`);

    expect(policyCommands(mutationProbe, "Accident")).toContain("DELETE");
    expect(policyCommands(mutationProbe, "AccidentPoliceReport")).toContain(
      "ALL"
    );
  });
});
