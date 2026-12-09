/**
 * Strip PostgreSQL `--` line comments and `/* *\/` block comments from a raw
 * migration.sql string, respecting single-quoted string literals (so a `--`
 * or `/*` inside a quoted message -- e.g. this repo's own RAISE EXCEPTION
 * text, `'... -- migrate them to ComplianceDoc ...'` -- is never mistaken for
 * a comment start). `''` is the SQL-standard escaped single quote inside a
 * string and is handled so it does not end the string early.
 *
 * ZERO-IMPORT MODULE (imports nothing): both consumers are test files that
 * read `.sql` off disk themselves; this function is pure text-in/text-out so
 * it is trivially unit-testable and has no bundle-boundary risk (C-8).
 *
 * Declared ONCE and shared (C-17): `compliance-catalog-lockstep.test.ts`'s
 * `locateConstraintBody` used a naive `indexOf(";")` to find a CHECK
 * constraint's end, which a `;` inside an in-CHECK comment could truncate
 * (measured, fixed in the same PR that added this module);
 * `migration-contract-window.test.ts` needs the identical stripping to scan
 * a migration's DDL without a commented-out `DROP COLUMN` example producing
 * a false positive.
 */
export function stripSqlComments(sql: string): string {
  let out = "";
  let i = 0;
  const n = sql.length;
  let inString = false;

  while (i < n) {
    const ch = sql[i];

    if (inString) {
      if (ch === "'") {
        // Escaped '' stays inside the string; a lone ' closes it.
        if (sql[i + 1] === "'") {
          out += "''";
          i += 2;
          continue;
        }
        inString = false;
        out += ch;
        i += 1;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "'") {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "-" && sql[i + 1] === "-") {
      // Line comment: skip to (not including) the next newline.
      const nl = sql.indexOf("\n", i);
      i = nl === -1 ? n : nl;
      continue;
    }

    if (ch === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}
