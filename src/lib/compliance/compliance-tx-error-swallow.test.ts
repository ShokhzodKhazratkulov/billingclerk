import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/**
 * E2 (panel L2-F1c, DEFECT_LOG.md C-7 `D-2026-0829-2`, recurring `D-2026-0804-1`):
 * "fail-open"/"claim, false on dup" is not implementable as a plain try/catch
 * around a statement that runs INSIDE the caller's own transaction — a caught
 * Postgres error still leaves that transaction ABORTED (25P02 on every later
 * statement), silently rolling back everything the caller already did in the
 * same transaction. The house cure is a SAVEPOINT: isolate the risky
 * statement so a caught conflict rolls back ONLY that savepoint, or make the
 * statement itself non-throwing (`createMany({ skipDuplicates: true })`,
 * which compiles to `INSERT ... ON CONFLICT DO NOTHING`).
 *
 * THE RULE (AST, never a raw-source regex — comments and strings are not
 * code, C-62): inside any function with a parameter typed
 * `Prisma.TransactionClient` (or an alias resolving to it — see isTxFunction)
 * or literally named `tx`/`db`/`client`/`trx`, a `catch` clause matching
 * EITHER of the repo's two swallow idioms —
 *   (1) the direct form: `if (isUniqueViolation(e) | isFkViolation(e))
 *       <branch>` whose branch does NOT end in a `throw`;
 *   (2) the NEGATED (guard-clause) form, which is the repo's actual dominant
 *       spelling: `if (!isUniqueViolation(e)) throw e;` (unwrapping
 *       parentheses and `&&`/`||` binaries) followed by any further
 *       statement in the SAME catch block that is not itself an
 *       unconditional throw —
 * must be preceded, SOMEWHERE in that same function AND textually BEFORE the
 * `try` statement that owns the catch (a SAVEPOINT written after the try
 * never actually wrapped the risky statement), by either (a) a raw
 * `SAVEPOINT` statement (a `$executeRaw` tagged template or a
 * `$executeRawUnsafe`/`$queryRawUnsafe` call whose text contains the word
 * SAVEPOINT), or (b) a `createMany({ ..., skipDuplicates: true, ... })` call
 * inside the try block that owns the catch. No allowlist by name — a real
 * fix or a real SAVEPOINT is the only way to go green.
 *
 * R2 RE-REVIEW (F1/F1c): round 1's guard recognised ONLY idiom (1) and ONLY
 * a param literally named `tx` or typed with the literal text
 * `TransactionClient` — blind to idiom (2) (13+ of the repo's own negated
 * sites) and to alias types (`Db = Prisma.TransactionClient | typeof
 * prisma`, `src/lib/customer.ts:15`). Both gaps are closed here; the
 * FALSIFICATION tests below prove each gap was real by reproducing it.
 * Coverage note (honest, not a repo-wide guarantee): this is a syntactic
 * AST walk over PARAMETER shapes and TOP-LEVEL catch-block statements. A
 * local alias (`const t = tx; ... t.foo.create(...)`) or a violation check
 * wrapped in a helper function (`function isDup(e) { return
 * isUniqueViolation(e); }`) is out of a syntactic guard's reach — the same
 * class of gap `truckNumber-retired.test.ts` documents for its own (d) flag.
 */
const REPO_ROOT = join(__dirname, "..", "..", "..");
const SELF = "src/lib/compliance/compliance-tx-error-swallow.test.ts";
const VIOLATION_CHECK = /^(isUniqueViolation|isFkViolation)$/;
/** Names the repo actually uses for a Prisma transaction handle. Broadened
 *  (F1) from the literal `tx` alone — `db`/`client`/`trx` are all live
 *  parameter names for the same shape (e.g. `src/lib/customer.ts`'s
 *  `db: Db`, `src/lib/inbox/pipeline-alarms.ts`'s helpers). */
const TX_PARAM_NAME = /^(tx|db|client|trx)$/;
/** A bare type-reference name that, even unresolved in this file, is
 *  overwhelmingly a Prisma-transaction-client alias in this codebase
 *  (`Db`, `TxClient`, `Tx`) — the "minimally" fallback from the panel's fix
 *  note when same-file alias resolution below finds nothing. */
const TX_ALIAS_NAME = /^(Db|TxClient|Tx)$/;

function trackedSourceFiles(): string[] {
  const output = execFileSync("git", ["ls-files", "--", "src/**/*.ts", "src/**/*.tsx"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  return output
    .split("\n")
    .filter(Boolean)
    .filter((relPath) => relPath !== SELF)
    .filter((relPath) => !relPath.startsWith("prisma/"));
}

interface Offense {
  line: number;
  text: string;
}

type TxFunctionNode = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration;

/** Same-file alias resolution: does `type <typeName> = ...` (anywhere in
 *  `sourceFile`) have a type text containing `TransactionClient`? Handles
 *  the repo's actual shape, `type Db = Prisma.TransactionClient | typeof
 *  prisma;` — a bare identifier param type that the old literal-text check
 *  could never see through. */
function aliasResolvesToTransactionClient(typeName: string, sourceFile: ts.SourceFile): boolean {
  let resolved = false;
  function visit(node: ts.Node) {
    if (resolved) return;
    if (ts.isTypeAliasDeclaration(node) && node.name.text === typeName) {
      resolved = /TransactionClient/.test(node.type.getText(sourceFile));
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return resolved;
}

function isTxFunction(node: ts.Node): node is TxFunctionNode {
  if (
    !ts.isFunctionDeclaration(node) &&
    !ts.isFunctionExpression(node) &&
    !ts.isArrowFunction(node) &&
    !ts.isMethodDeclaration(node)
  ) {
    return false;
  }
  return node.parameters.some((param) => {
    if (ts.isIdentifier(param.name) && TX_PARAM_NAME.test(param.name.text)) return true;
    if (!param.type) return false;
    const typeText = param.type.getText();
    if (/Prisma\s*\.\s*TransactionClient|(?:^|[^.\w])TransactionClient\b/.test(typeText)) return true;
    // A bare identifier type (`Db`, `TxClient`, ...) — resolve it against a
    // same-file `type X = ...` alias first; fall back to the name itself
    // when it isn't declared in this file (e.g. imported from elsewhere).
    if (ts.isTypeReferenceNode(param.type) && ts.isIdentifier(param.type.typeName)) {
      const bareName = param.type.typeName.text;
      if (aliasResolvesToTransactionClient(bareName, param.getSourceFile())) return true;
      if (TX_ALIAS_NAME.test(bareName)) return true;
    }
    return false;
  });
}

/** Every statement reachable as a DIRECT execution path from `block`'s
 *  statements (no descent into nested functions — a throw inside a callback
 *  passed to something else does not count as "this branch throws"). */
function branchEndsInThrow(stmt: ts.Statement): boolean {
  if (ts.isThrowStatement(stmt)) return true;
  if (ts.isBlock(stmt)) {
    const last = stmt.statements[stmt.statements.length - 1];
    return last ? branchEndsInThrow(last) : false;
  }
  if (ts.isIfStatement(stmt)) {
    // Both arms must throw for the overall if to "end in a throw"; an if
    // with no else does not.
    if (!stmt.elseStatement) return false;
    return branchEndsInThrow(stmt.thenStatement) && branchEndsInThrow(stmt.elseStatement);
  }
  return false;
}

function isViolationCheckCall(expr: ts.Expression): boolean {
  if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)) {
    return VIOLATION_CHECK.test(expr.expression.text);
  }
  // `isUniqueViolation(e) || isFkViolation(e)` — either side counts.
  if (ts.isBinaryExpression(expr)) {
    return isViolationCheckCall(expr.left) || isViolationCheckCall(expr.right);
  }
  if (ts.isParenthesizedExpression(expr)) return isViolationCheckCall(expr.expression);
  return false;
}

/** The NEGATED form of a violation check — `!isUniqueViolation(e)`,
 *  unwrapping parens and descending into `&&`/`||` binaries so
 *  `!isUniqueViolation(e) || !isFkViolation(e)` also counts (F1(i)). */
function isNegatedViolationCheck(expr: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(expr)) return isNegatedViolationCheck(expr.expression);
  if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.ExclamationToken) {
    return isViolationCheckCall(expr.operand);
  }
  if (ts.isBinaryExpression(expr)) {
    return isNegatedViolationCheck(expr.left) || isNegatedViolationCheck(expr.right);
  }
  return false;
}

/** Does `catchClause` contain a swallow of isUniqueViolation/isFkViolation,
 *  in either of the repo's two idioms? Only looks at TOP-LEVEL statements of
 *  the catch block (matching how the repo actually writes both shapes):
 *   (1) `if (isUniqueViolation(e)) return false; throw e;` — the `if`'s OWN
 *       branch does not end in a throw.
 *   (2) `if (!isUniqueViolation(e)) throw e; <continue>` — the `if` DOES end
 *       in a throw (on the negated condition), but is followed by at least
 *       one further top-level catch statement that is not itself an
 *       unconditional throw (F1(i)). */
function hasSwallowingBranch(catchClause: ts.CatchClause): boolean {
  const statements = catchClause.block.statements;
  for (let i = 0; i < statements.length; i++) {
    const stmt = statements[i];
    if (!ts.isIfStatement(stmt)) continue;
    if (isViolationCheckCall(stmt.expression)) {
      if (!branchEndsInThrow(stmt.thenStatement)) return true;
      continue;
    }
    if (
      isNegatedViolationCheck(stmt.expression) &&
      !stmt.elseStatement &&
      branchEndsInThrow(stmt.thenStatement)
    ) {
      const rest = statements.slice(i + 1);
      if (rest.length > 0 && rest.some((s) => !branchEndsInThrow(s))) return true;
    }
  }
  return false;
}

/** Start position (in `sourceFile`) of every raw SAVEPOINT statement inside
 *  the function's own source text (tagged template on $executeRaw/
 *  $queryRaw, or a *Unsafe call argument). Returns ALL positions (not just
 *  "found any") so the caller can require textual precedence over a
 *  specific `try` (F1(iii)) rather than mere existence anywhere. */
function savepointStatementPositions(fn: TxFunctionNode, sourceFile: ts.SourceFile): number[] {
  const positions: number[] = [];
  function visit(node: ts.Node) {
    if (ts.isTaggedTemplateExpression(node)) {
      const tagText = node.tag.getText(sourceFile);
      const templateText = node.template.getText(sourceFile);
      if (/\$executeRaw|\$queryRaw/.test(tagText) && /SAVEPOINT/i.test(templateText)) {
        positions.push(node.getStart(sourceFile));
      }
    }
    if (
      ts.isCallExpression(node) &&
      /\$(execute|query)RawUnsafe$/.test(node.expression.getText(sourceFile))
    ) {
      for (const arg of node.arguments) {
        if (/SAVEPOINT/i.test(arg.getText(sourceFile))) {
          positions.push(node.getStart(sourceFile));
          break;
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  if (fn.body) visit(fn.body);
  return positions;
}

/** Is there a raw SAVEPOINT statement in `fn` that textually PRECEDES
 *  `tryStatement`'s own start (F1(iii))? A SAVEPOINT written after the try
 *  it's supposed to protect never actually wrapped the risky statement. */
function hasSavepointBeforeTry(
  fn: TxFunctionNode,
  sourceFile: ts.SourceFile,
  tryStatement: ts.TryStatement
): boolean {
  const tryStart = tryStatement.getStart(sourceFile);
  return savepointStatementPositions(fn, sourceFile).some((pos) => pos < tryStart);
}

/** Does the TRY block that owns `catchClause` contain a `.createMany({
 *  ..., skipDuplicates: true, ... })` call — the non-throwing alternative to
 *  a SAVEPOINT (INSERT ... ON CONFLICT DO NOTHING never raises)? */
function tryBlockUsesSkipDuplicatesCreateMany(tryBlock: ts.Block): boolean {
  let found = false;
  function visit(node: ts.Node) {
    if (found) return;
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "createMany"
    ) {
      const arg = node.arguments[0];
      if (arg && ts.isObjectLiteralExpression(arg)) {
        for (const prop of arg.properties) {
          if (
            ts.isPropertyAssignment(prop) &&
            ts.isIdentifier(prop.name) &&
            prop.name.text === "skipDuplicates" &&
            prop.initializer.kind === ts.SyntaxKind.TrueKeyword
          ) {
            found = true;
            return;
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tryBlock);
  return found;
}

function scanSource(relPath: string, source: string): Offense[] {
  const sourceFile = ts.createSourceFile(
    relPath,
    source,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ true,
    relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const offenses: Offense[] = [];
  const lineOf = (node: ts.Node) =>
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

  function visit(node: ts.Node) {
    if (isTxFunction(node) && node.body) {
      const fn = node;
      const fnBody: ts.Node = node.body;
      function findCatches(inner: ts.Node) {
        // Do not descend into a NESTED tx-function — it is scanned as its
        // own unit by the outer visit() traversal reaching it directly.
        if (inner !== fn && isTxFunction(inner)) return;
        if (ts.isTryStatement(inner) && inner.catchClause) {
          const catchClause = inner.catchClause;
          if (hasSwallowingBranch(catchClause)) {
            const guarded =
              hasSavepointBeforeTry(fn, sourceFile, inner) ||
              tryBlockUsesSkipDuplicatesCreateMany(inner.tryBlock);
            if (!guarded) {
              offenses.push({ line: lineOf(catchClause), text: catchClause.getText(sourceFile).slice(0, 160) });
            }
          }
        }
        ts.forEachChild(inner, findCatches);
      }
      findCatches(fnBody);
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return offenses;
}

function scanFile(relPath: string): Offense[] {
  const abs = join(REPO_ROOT, relPath);
  if (!existsSync(abs)) return [];
  return scanSource(relPath, readFileSync(abs, "utf8"));
}

// Full compiler-AST scans exceeded the five-second unit limit on hosted CI.
// Keep every tracked file and assertion; budget these repository-size checks separately.
describe("no in-tx error swallow without a SAVEPOINT (C-7, D-2026-0829-2)", () => {
  it("no tracked file has a catch that returns/continues on isUniqueViolation/isFkViolation inside an open tx without a SAVEPOINT (preceding the try) or a skipDuplicates createMany", { timeout: 30_000 }, () => {
    const offenders: string[] = [];
    for (const relPath of trackedSourceFiles()) {
      const hits = scanFile(relPath);
      if (hits.length > 0) offenders.push(`${relPath}: ${hits.map((h) => `L${h.line}`).join(", ")}`);
    }
    expect(offenders).toEqual([]);
  });

  it("known SAVEPOINT-protected precedents stay green, INCLUDING the repo's negated-idiom sites (R2-F1)", () => {
    for (const relPath of [
      "src/lib/inbox/pipeline-alarms.ts",
      "src/lib/audit.ts",
      "src/lib/compliance/write.ts",
      // Negated-idiom (`if (!isUniqueViolation(e)) throw e;`) SAVEPOINT
      // precedents — these are exactly the files the R1 guard's "precedents
      // stay green" claim was VACUOUS for (it never classified them as
      // swallows at all). Re-verified here now that the guard can see them.
      "src/lib/inbox/closure-verifier-writes.ts",
      "src/lib/inbox/producers.ts",
      "src/lib/inbox/command-store.ts",
      "src/lib/mcp/inbox-proposals.ts",
      "src/lib/recon-agent/payer-alias-store.ts",
      "src/lib/recon-agent/intake-drafts.ts",
      "src/lib/ar-agent/follow-up-pause.ts",
    ]) {
      expect(scanFile(relPath), relPath).toEqual([]);
    }
  });

  it("the fixed markComplianceAlertSent (createMany/skipDuplicates) and the cron/billing ar-agent claim stay green", () => {
    expect(scanFile("src/lib/compliance/alert-marker.ts")).toEqual([]);
    expect(scanFile("src/lib/ar-agent/cron-claim.ts")).toEqual([]);
  });

  it("the fixed resolveCustomerId (SAVEPOINT-wrapped create, F2) stays green", () => {
    expect(scanFile("src/lib/customer.ts")).toEqual([]);
  });

  it("FALSIFICATION: the pre-fix create+catch shape (direct idiom, no SAVEPOINT, no createMany) is flagged", () => {
    // A synthetic receiver name ("exampleMarker", NOT the real
    // "complianceAlertSent") on purpose: this string is real SOURCE TEXT fed
    // to scanSource, and compliance-alert-single-writer.test.ts's own
    // regex-over-raw-source scan would otherwise flag the literal substring
    // "complianceAlertSent.create(" appearing here as a second writer.
    const preFix = `
      import type { Prisma } from "@prisma/client";
      import { isUniqueViolation } from "@/lib/prisma-errors";
      export async function markExampleSent(
        tx: Prisma.TransactionClient,
        orgId: string,
        exampleId: string,
        leadDays: number
      ): Promise<boolean> {
        try {
          await tx.exampleMarker.create({ data: { orgId, exampleId, leadDays } });
          return true;
        } catch (error) {
          if (isUniqueViolation(error)) return false;
          throw error;
        }
      }
    `;
    const hits = scanSource("scratch-falsify.ts", preFix);
    expect(hits.length).toBeGreaterThan(0);
  });

  it("FALSIFICATION (R2-F1, negated idiom): the repo's DOMINANT 'if (!check) throw; <continue>' shape is flagged when unguarded — this is the shape R1's guard could not see", () => {
    const preFix = `
      import type { Prisma } from "@prisma/client";
      import { isUniqueViolation } from "@/lib/prisma-errors";
      export async function markExampleSentNegated(
        tx: Prisma.TransactionClient,
        orgId: string,
        exampleId: string
      ): Promise<boolean> {
        try {
          await tx.exampleMarker.create({ data: { orgId, exampleId } });
          return true;
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          return false;
        }
      }
    `;
    const hits = scanSource("scratch-falsify-negated.ts", preFix);
    expect(hits.length).toBeGreaterThan(0);
  });

  it("FALSIFICATION (R2-F1, alias tx param): a 'db: Db' parameter (Db = Prisma.TransactionClient | typeof prisma, the exact customer.ts shape) is recognised as a tx function", () => {
    const preFix = `
      import type { Prisma } from "@prisma/client";
      import prisma from "@/lib/db";
      import { isUniqueViolation } from "@/lib/prisma-errors";
      type Db = Prisma.TransactionClient | typeof prisma;
      export async function markExampleSentAlias(
        db: Db,
        orgId: string,
        exampleId: string
      ): Promise<boolean> {
        try {
          await db.exampleMarker.create({ data: { orgId, exampleId } });
          return true;
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          return false;
        }
      }
    `;
    const hits = scanSource("scratch-falsify-alias.ts", preFix);
    expect(hits.length).toBeGreaterThan(0);
  });

  it("FALSIFICATION (R2-F1(iii), position check): a SAVEPOINT statement AFTER the try (never actually wrapping it) does not count as a guard", () => {
    const preFix = `
      import type { Prisma } from "@prisma/client";
      import { isUniqueViolation } from "@/lib/prisma-errors";
      export async function markExampleSentLateSavepoint(
        tx: Prisma.TransactionClient,
        orgId: string,
        exampleId: string
      ): Promise<boolean> {
        try {
          await tx.exampleMarker.create({ data: { orgId, exampleId } });
          return true;
        } catch (error) {
          if (isUniqueViolation(error)) return false;
          throw error;
        }
        // A real SAVEPOINT statement exists in this function, but it comes
        // AFTER the try/catch it would need to protect — it never wraps the
        // risky statement, so the guard must not treat this as fixed.
        await tx.$executeRaw\`SAVEPOINT too_late_to_help\`;
      }
    `;
    const hits = scanSource("scratch-falsify-late-savepoint.ts", preFix);
    expect(hits.length).toBeGreaterThan(0);
  });
});
