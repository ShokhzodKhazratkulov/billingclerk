import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const req = createRequire(new URL('../package.json', import.meta.url));
const ts = req('typescript');
const providerPath = new URL('../src/providers/app-provider.tsx', import.meta.url);
const providerSource = ts.createSourceFile(providerPath.pathname,
  fs.readFileSync(providerPath, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const declarations = new Map();
function visit(node) {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) &&
    ['getLoad', 'getTrip'].includes(node.name.text)) declarations.set(node.name.text, node.getText(providerSource));
  ts.forEachChild(node, visit);
}
visit(providerSource);
assert.equal(declarations.size, 2, 'Both actual AppProvider selectors must be exercised');

// Execute the actual selector expressions, with persistent React hook slots and
// deferred passive effects. This catches the original helper's render/effect gap
// without requiring a native renderer or replacing selectors with test copies.
function fixture() {
  const callbacks = []; const refs = []; let cursor = 0; let pendingEffects = [];
  const react = {
    useCallback: (callback, dependencies) => {
      const index = cursor++;
      const previous = callbacks[index];
      if (!previous || previous.dependencies.length !== dependencies.length ||
        dependencies.some((value, i) => !Object.is(value, previous.dependencies[i]))) {
        callbacks[index] = { callback, dependencies };
      }
      return callbacks[index].callback;
    },
    useRef: initial => { const index = cursor++; return refs[index] ??= { current: initial }; },
    useEffect: effect => { cursor += 1; pendingEffects.push(effect); },
  };
  const stableExports = {};
  const stableSource = fs.readFileSync(new URL('../src/providers/use-stable-callback.ts', import.meta.url), 'utf8');
  const compile = text => ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(compile(stableSource), { exports: stableExports, require: name => {
    assert.equal(name, 'react'); return react;
  } });
  const selectors = vm.runInNewContext(`${compile(`
    function renderSelectors(loads, trips) {
      const ${declarations.get('getLoad')};
      const ${declarations.get('getTrip')};
      return { getLoad, getTrip };
    }
  `)}; renderSelectors`, { useCallback: react.useCallback, useStableCallback: stableExports.useStableCallback });
  return {
    render: (loads, trips) => { cursor = 0; return selectors(loads, trips); },
    flushEffects: () => { const effects = pendingEffects; pendingEffects = []; for (const effect of effects) effect(); },
  };
}

test('detail consumers see refreshed load and trip status during the first render, before effects', () => {
  const f = fixture();
  const initial = f.render([{ id: 'load-A', status: 'Pending' }], [{ id: 'trip-A', status: 'Planned' }]);
  assert.equal(initial.getLoad('load-A').status, 'Pending');
  assert.equal(initial.getTrip('trip-A').status, 'Planned');
  f.flushEffects();
  const updatedLoad = { id: 'load-A', status: 'InTransit' };
  const updatedTrip = { id: 'trip-A', status: 'Active' };
  const next = f.render([updatedLoad], [updatedTrip]);
  assert.equal(next.getLoad('load-A'), updatedLoad);
  assert.equal(next.getTrip('trip-A'), updatedTrip);
  assert.notEqual(next.getLoad, initial.getLoad);
  assert.notEqual(next.getTrip, initial.getTrip);
});

test('selectors preserve identity for an unchanged snapshot and update independently', () => {
  const f = fixture(); const loads = [{ id: 'load-A' }]; const trips = [{ id: 'trip-A' }];
  const initial = f.render(loads, trips); f.flushEffects();
  const unchanged = f.render(loads, trips); f.flushEffects();
  assert.equal(unchanged.getLoad, initial.getLoad); assert.equal(unchanged.getTrip, initial.getTrip);
  const newLoad = f.render([...loads], trips); f.flushEffects();
  assert.notEqual(newLoad.getLoad, initial.getLoad); assert.equal(newLoad.getTrip, initial.getTrip);
  const newTrip = f.render(loads, [...trips]);
  assert.notEqual(newTrip.getTrip, initial.getTrip);
});

test('a replaced workspace returns null for prior load/trip ids before passive effects', () => {
  const f = fixture();
  f.render([{ id: 'old-load' }], [{ id: 'old-trip' }]); f.flushEffects();
  const next = f.render([{ id: 'new-load' }], [{ id: 'new-trip' }]);
  assert.equal(next.getLoad('old-load'), null); assert.equal(next.getTrip('old-trip'), null);
  assert.equal(next.getLoad('new-load').id, 'new-load');
  assert.equal(next.getTrip('new-trip').id, 'new-trip');
  const empty = f.render([], []);
  assert.equal(empty.getLoad('new-load'), null); assert.equal(empty.getTrip('new-trip'), null);
});
