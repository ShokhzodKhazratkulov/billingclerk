import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * The VIN capture sheet must not be able to see the expected VIN.
 *
 * SCOPE, ruled 2026-08-14 — read this before you strengthen anything here. This
 * guard does NOT make `validate-vin` proof of observation, and the owner has
 * accepted that it is not. The full VIN reaches the driver on every other
 * surface, including the load detail screen — one back-swipe from this sheet.
 * Anyone determined to copy rather than read already can. What the guard buys
 * is narrower and still worth having — the answer is not on the sheet itself,
 * so validating is a deliberate act instead of a pre-filled field to tap
 * past, which is what it used to be.
 *
 * The load detail screen's VIN line moved into `load-detail-contract.ts`
 * (Phase 2 composition rebuild, S2) — every visual decision the screen makes,
 * including this string, is derived there now and rendered verbatim, so the
 * full-VIN render site pinned below moved with it.
 *
 * That used to be a role check on the wire, which withheld the VIN from the
 * driver everywhere. Now the wire carries it and the restriction is scoped to
 * this surface — so it needs a guard, or it is a comment that the next author
 * deletes in good faith (C-2: a rule that is drawn rather than enforced).
 *
 * Comments are stripped before matching on purpose: the file explains WHY it
 * must not read `rawVin`, and the explanation must not trip its own guard.
 */

/** Surfaces that ask the driver to observe a VIN. Add to this, never remove. */
const CAPTURE_SURFACES = ['src/components/driver-workflow-panel.tsx'];

/**
 * The other half of the same ruling, and the half nothing was checking: the
 * full VIN must REMAIN on the surfaces that carry it. A blindness guard alone
 * is satisfied by deleting the VIN everywhere, which would quietly restore the
 * behaviour PR 359 was written to end while every test stayed green. (Written
 * without a leading hash on purpose: this directory is scanned by the
 * colour-literal guard in src/design/foundation.test.ts, and a hash followed by
 * three hex digits is a colour to that regex. It caught this comment.)
 *
 * These are render-site patterns, not word-boundary ones. `/\bload\.vin\b/`
 * matches the null check on load-detail-screen.tsx:151 as happily as the render
 * on :161, so it survives collapsing the screen to last-six-only — a guard that
 * cannot fail is not a guard.
 */
const FULL_VIN_SURFACES: [string, RegExp][] = [
  ['src/screens/load-detail-contract.ts', /\$\{load\.vin\}/],
  ['src/components/vehicle-manifest.tsx', /\{vehicle\.rawVin\}/],
];

// Resolved from this file's own directory, never the cwd. Run from the repo
// root instead of apps/mobile, the old relative form threw ENOENT.
const MOBILE_ROOT = new URL('../../', import.meta.url);

function readMobileSource(relativePath: string): string {
  return readFileSync(new URL(relativePath, MOBILE_ROOT), 'utf8');
}

function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

describe('VIN capture blindness', () => {
  for (const relativePath of CAPTURE_SURFACES) {
    it(`${relativePath} never reads the expected VIN`, () => {
      const code = withoutComments(readMobileSource(relativePath));

      // The manifest's own field, and the load-level mirror of it.
      expect(code).not.toMatch(/\brawVin\b/);
      expect(code).not.toMatch(/\bload\.vin\b/);
      expect(code).not.toMatch(/\bvehicle\.vin\b/);
    });
  }

  // The three regexes above are a token blacklist, and a blacklist over a
  // 500-line panel is defeated by ordinary TypeScript: `const { vin: assigned }
  // = load`, `load['vin']`, a helper that returns the VIN, spreading the load
  // into props. Measured before this suite was extended — 6 of 8 real mutations
  // that put the expected VIN on the sheet passed it, with the file green.
  //
  // The sheet is now its own module, and these three checks are structural
  // rather than textual. Together they say: the VIN has no type-level route
  // into this file, no import route, and no runtime route through a value the
  // parent handed over.
  describe('the capture sheet is structurally incapable of reading a VIN', () => {
    const SHEET = 'src/components/vin-capture-sheet.tsx';
    const sheetSource = readMobileSource(SHEET);
    const sheetFile = ts.createSourceFile(
      SHEET,
      sheetSource,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX
    );

    it('declares no prop that can carry a VIN', () => {
      // Walks the DECLARED property names of every interface and type literal
      // in the module. `MobileVehicle` is never imported, so `rawVin` cannot
      // arrive by name — this is what catches widening the props back out.
      //
      // Matched by PATTERN, not by an exact-name blacklist. A blacklist of
      // {vin, rawVin} is walked straight past by a new prop called
      // `expectedVin`, which is the whole defect being fixed here — measured:
      // an `expectedVin` prop fed from the parent rendered as the input hint
      // with all eight of these tests green.
      const declared: string[] = [];
      const visit = (node: ts.Node): void => {
        if (ts.isPropertySignature(node) && node.name) {
          declared.push(node.name.getText(sheetFile));
        }
        ts.forEachChild(node, visit);
      };
      visit(sheetFile);

      expect(declared).toContain('vinLast6');
      expect(
        declared.filter((name) => /vin/i.test(name) && name !== 'vinLast6')
      ).toEqual([]);
    });

    it('imports nothing that could reach a load', () => {
      const imported = sheetFile.statements
        .filter(ts.isImportDeclaration)
        .map((statement) => (statement.moduleSpecifier as ts.StringLiteral).text);

      // `@/domain/types` is the module that would let the VIN back in by type.
      expect(imported).not.toContain('@/domain/types');
      for (const specifier of imported) {
        expect([
          'react',
          'react-native',
          '@/design',
          '@billingclerk/shared/p6/vehicle-contract',
        ]).toContain(specifier);
      }
    });

    it('reads only the three mapped fields off its choices, and never a whole value', () => {
      // The check the type system cannot make. `MobileVehicle[]` is assignable
      // to `readonly VinCaptureChoice[]`, so without the parent's mapping the
      // sheet would hold objects still carrying `rawVin` — and
      // `JSON.stringify(props.choices[0])` would render all 17 characters with
      // no type error and no disallowed import. Banning whole-value
      // serialisation is what closes that, and it is tractable because this
      // module is small and single-purpose.
      const readNames = new Set<string>();
      const visit = (node: ts.Node): void => {
        if (ts.isPropertyAccessExpression(node)) {
          readNames.add(node.name.text);
        }
        if (ts.isElementAccessExpression(node)) {
          const argument = node.argumentExpression;
          // A computed read of a literal name is the same read spelled twice.
          if (ts.isStringLiteral(argument)) readNames.add(argument.text);
          // A non-literal computed read could be anything at runtime.
          else expect(ts.isNumericLiteral(argument)).toBe(true);
        }
        ts.forEachChild(node, visit);
      };
      visit(sheetFile);

      expect(
        [...readNames].filter((name) => /vin/i.test(name) && name !== 'vinLast6')
      ).toEqual([]);

      const stripped = withoutComments(sheetSource);
      // Whole-value escapes. Each of these renders every property of an object
      // without ever naming one, so a name-based check cannot see them.
      // `Object.values(choice).join(' ')` was measured passing the first
      // version of this guard, printing all 17 characters.
      expect(stripped).not.toMatch(/JSON\s*\.\s*stringify/);
      expect(stripped).not.toMatch(/Object\s*\.\s*(values|entries|assign|keys)/);
      // No `{...choices}` / `{...props}` — a spread hands the whole object to
      // a renderer without ever naming a property.
      expect(stripped).not.toMatch(/\{\s*\.\.\.\s*[A-Za-z_$]/);
    });

    it('clamps the last-six slot, so a whole VIN handed to it cannot render', () => {
      // The claim the sheet's own comment makes, now actually checked. Before
      // this, the assertion here was `toMatch(/vinLast6/)` — a token-presence
      // check standing in for an enforcement that did not exist, which is the
      // exact shape (C-2, drawn not enforced) this whole guard was built to
      // prevent, sitting inside the guard.
      expect(withoutComments(sheetSource)).toMatch(
        /vinLast6\s*\.\s*slice\(\s*-6\s*\)/
      );
    });

    it('is handed a mapping the parent builds field by field, never its vehicles', () => {
      // The runtime half, and the one the type system cannot make: a
      // `MobileVehicle[]` is assignable to `readonly VinCaptureChoice[]`, so
      // `choices={load.vehicles}` typechecks while handing over objects that
      // still carry `rawVin`. Pin the mapping itself: three fields, each read
      // straight off the mapped vehicle under its own name. That refuses
      // `vinLast6: assigned ?? vehicle.vinLast6`, which was measured rendering
      // the whole expected VIN in a chip label with every test green.
      const panelPath = 'src/components/driver-workflow-panel.tsx';
      const panelFile = ts.createSourceFile(
        panelPath,
        readMobileSource(panelPath),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX
      );

      let mapping: ts.ObjectLiteralExpression | null = null;
      const visit = (node: ts.Node): void => {
        if (
          ts.isJsxAttribute(node) &&
          node.name.getText(panelFile) === 'choices' &&
          node.initializer &&
          ts.isJsxExpression(node.initializer) &&
          node.initializer.expression &&
          ts.isCallExpression(node.initializer.expression) &&
          ts.isPropertyAccessExpression(node.initializer.expression.expression) &&
          node.initializer.expression.expression.name.text === 'map'
        ) {
          const [callback] = node.initializer.expression.arguments;
          if (callback && ts.isArrowFunction(callback)) {
            const body = ts.isParenthesizedExpression(callback.body)
              ? callback.body.expression
              : callback.body;
            if (ts.isObjectLiteralExpression(body)) mapping = body;
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(panelFile);

      expect(mapping).not.toBeNull();
      const fields = (mapping as unknown as ts.ObjectLiteralExpression).properties.map(
        (property) => {
          if (!ts.isPropertyAssignment(property)) return 'UNSUPPORTED';
          const name = property.name.getText(panelFile);
          const value = property.initializer;
          // `vehicle.<name>` and nothing else — no fallback, no coalesce, no
          // helper call, no renamed local.
          const readsItsOwnField =
            ts.isPropertyAccessExpression(value) &&
            ts.isIdentifier(value.expression) &&
            value.name.text === name;
          return readsItsOwnField ? name : `SMUGGLED:${name}`;
        }
      );
      expect(fields).toEqual(['id', 'vehicleInfo', 'vinLast6']);
    });
  });

  it('still identifies the car by its serial, so the driver knows which one', () => {
    const code = withoutComments(
      readMobileSource('src/components/driver-workflow-panel.tsx')
    );
    // Falsification anchor: a guard that passes on an empty file proves
    // nothing. The sheet must go on naming the vehicle by its last six.
    expect(code).toMatch(/\bvinLast6\b/);
  });

  for (const [relativePath, rendersFullVin] of FULL_VIN_SURFACES) {
    it(`${relativePath} still renders the whole VIN`, () => {
      const code = withoutComments(readMobileSource(relativePath));
      expect(code).toMatch(rendersFullVin);
    });
  }
});
