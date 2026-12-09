import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseSetCookieHeader } from 'better-auth/cookies';
import { safeJSONParse } from '@better-auth/core/utils/json';

// Exercise the installed SDK's encoder and parser against the actual app
// helpers. Only native storage, network responses and registration are fake;
// all credentials live in these per-test Maps and use synthetic values.
const root = fileURLToPath(new URL('..', import.meta.url));
const req = createRequire(new URL('../package.json', import.meta.url));
const ts = req('typescript');
const { QueryClient } = req('@tanstack/react-query');
const sdk = fs.readFileSync(req.resolve('@better-auth/expo/client'), 'utf8');
assert.ok(sdk.includes('function normalizeCookieName(') && sdk.includes('const expoClient ='),
  'Review storage contract tests when the installed Better Auth adapter changes');
assert.ok(sdk.includes('function getSetCookie(') && sdk.includes('function getCookie('),
  'Review cookie parser tests when the installed Better Auth parser changes');
const adapterSource = sdk.slice(sdk.indexOf('function normalizeCookieName('), sdk.indexOf('const expoClient ='));
const cookieSource = sdk.slice(sdk.indexOf('function getSetCookie('), sdk.indexOf('function getCookie('));
const storageAdapter = vm.runInNewContext(`${adapterSource}; storageAdapter`, { console: { error() {} } });
const getSetCookie = vm.runInNewContext(`${cookieSource}; getSetCookie`, {
  parseSetCookieHeader$1: parseSetCookieHeader,
  safeJSONParse: safeJSONParse,
});
const AUTH = 'billingclerk_cookie';
const SELECTION = 'billingclerk_active_workspace_v1';
const listed = { activeOrgId: 'new-org', organizations: [{ id: 'new-org', name: 'New', role: 'driver' }] };
async function fixture(chunked = false) {
  const map = new Map(); const writes = []; const resumed = [];
  let api = async () => listed; let beforeWrite = () => {}; let afterWrite = () => {}; let duringStage = () => {}; let beforeRead = () => {};
  const native = { getItem: key => { beforeRead(key); return map.get(key) ?? null; }, setItem: (key, value) => {
    writes.push([key, value]); if (beforeWrite(key, value, writes.length) === 'drop') return;
    map.set(key, value); afterWrite(key, value, writes.length);
  } };
  const cache = new Map();
  function load(name) {
    if (cache.has(name)) return cache.get(name);
    if (name === '@better-auth/expo/client') return { storageAdapter: storage => storageAdapter(storage === native ? storage : {
      getItem: storage.getItem, setItem: (key, value) => { storage.setItem(key, value); duringStage(key, value); },
    }), getSetCookie };
    if (name === 'expo-secure-store') return native;
    if (name === './api') return { apiRequestWithDeadline: (...args) => api(...args) };
    if (name === './notification-registration') return { registerCurrentNotificationState: async () => 'enabled' };
    if (name === './mobile-device-client') return {
      suspendMobileDeviceRegistration: async () => {}, revokeMobileInstallation: async () => {},
      resumeMobileDeviceRegistration: () => resumed.push(load('./actor-scope').currentActorScope()),
    };
    if (!name.startsWith('./')) return req(name);
    const file = path.join(root, 'src/lib', name.slice(2) + '.ts');
    const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const exported = {}; cache.set(name, exported);
    vm.runInNewContext(compiled, { exports: exported, require: load, console, Promise }, { filename: file });
    return exported;
  }
  const session = load('./workspace-session'); const actor = load('./actor-scope');
  const actual = storageAdapter(native);
  const oldCookie = JSON.stringify({ 'better-auth.session_token': { value: 'synthetic-A' },
    ...(chunked ? { 'better-auth.session_data': { value: 'x'.repeat(4800) } } : {}), bc_active_org: { value: 'old-org' } });
  const oldSelection = JSON.stringify({ userId: 'A', organizationId: 'old-org' });
  await actual.setItem(AUTH, oldCookie); await actual.setItem(SELECTION, oldSelection); writes.length = 0;
  session.bindWorkspaceSession('A', 'session-A'); actor.bindActorScope({ userId: 'A', orgId: 'old-org' });
  const replace = (bind = true) => {
    map.set(AUTH, JSON.stringify({ 'better-auth.session_token': { value: 'synthetic-B' }, bc_active_org: { value: 'B-org' } }));
    map.set(SELECTION, JSON.stringify({ userId: 'B', organizationId: 'B-org' }));
    if (bind) session.bindWorkspaceSession('B', 'session-B');
    actor.bindActorScope({ userId: 'B', orgId: 'B-org' });
  };
  return { map, writes, resumed, oldCookie, oldSelection, actual, actor, session, replace,
    organizations: load('./mobile-organizations'),
    workflow: load('./mobile-workspace-notifications'),
    api: fn => { api = fn; }, beforeWrite: fn => { beforeWrite = fn; }, afterWrite: fn => { afterWrite = fn; }, duringStage: fn => { duringStage = fn; }, beforeRead: fn => { beforeRead = fn; } };
}

test('cancelled real QueryClient GET cannot overwrite a completed workspace switch', async () => {
  const f = await fixture(true);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const key = ['mobile-organizations', 'A'];
  let finishOldList; let oldContinuation;
  f.api((_path, _schema, options) => options?.method === 'POST'
    ? Promise.resolve({ ok: true, activeOrgId: 'new-org' })
    : new Promise(resolve => { finishOldList = resolve; }));
  const request = client.fetchQuery({ queryKey: key, queryFn: () => {
    oldContinuation = f.organizations.listMobileOrganizations('A');
    return oldContinuation;
  } }).catch(() => {});
  assert.equal(typeof finishOldList, 'function');
  // The provider claims ownership synchronously BEFORE cancellation can yield.
  const intent = f.session.beginWorkspaceIntent('A');
  try {
    await client.cancelQueries();
    await f.workflow.selectMobileOrganizationWithDeviceFence('A', 'new-org', intent);
    client.removeQueries(); client.setQueryData(key, listed);
    const committed = Array.from(f.map); const writeCount = f.writes.length;
    finishOldList({ activeOrgId: 'old-org', organizations: [{ id: 'old-org', name: 'Old', role: 'admin' }] });
    await assert.rejects(oldContinuation, error => error.code === 'workspace_session_changed');
    await request;
    assert.deepEqual(Array.from(f.map), committed); assert.equal(f.writes.length, writeCount);
    assert.equal(JSON.parse(f.actual.getItem(AUTH)).bc_active_org.value, 'new-org');
    assert.equal(JSON.parse(f.actual.getItem(SELECTION)).organizationId, 'new-org');
    assert.equal(f.actor.currentActorScope().orgId, 'new-org');
    assert.equal(client.getQueryData(key).activeOrgId, 'new-org');
    assert.throws(() => f.session.captureWorkspaceContinuation('A'));
  } finally { intent.release(); client.clear(); }
  assert.equal(f.session.captureWorkspaceContinuation('A').isCurrent(), true);
});

test('direct switch closes read admission before its first await and releases after failure', async () => {
  const f = await fixture(); let finishSelection; let requests = 0;
  f.api(() => { requests += 1; return new Promise(resolve => { finishSelection = resolve; }); });
  const oldRead = f.session.captureWorkspaceContinuation('A');
  const switching = f.workflow.selectMobileOrganizationWithDeviceFence('A', 'new-org');
  assert.equal(oldRead.isCurrent(), false);
  await assert.rejects(f.organizations.listMobileOrganizations('A'), error => error.code === 'workspace_session_changed');
  for (let turn = 0; !finishSelection && turn < 50; turn += 1) await Promise.resolve();
  assert.equal(requests, 1);
  finishSelection({ ok: true, activeOrgId: 'wrong-org' });
  await assert.rejects(switching, /different workspace/);
  assert.equal(f.session.captureWorkspaceContinuation('A').isCurrent(), true);
  assert.equal(f.actual.getItem(AUTH), f.oldCookie);
});

test('a GET already staging SDK chunks aborts when switch intent claims workspace', async () => {
  const f = await fixture(true); let intent;
  f.duringStage(() => { intent ??= f.session.beginWorkspaceIntent('A'); });
  await assert.rejects(f.organizations.listMobileOrganizations('A'), error => error.code === 'workspace_session_changed');
  assert.equal(f.writes.length, 0); assert.equal(f.actual.getItem(AUTH), f.oldCookie);
  assert.equal(f.actual.getItem(SELECTION), f.oldSelection);
  assert.ok(intent);
  f.duringStage(() => {}); f.api(async () => ({ ok: true, activeOrgId: 'new-org' }));
  try {
    await f.workflow.selectMobileOrganizationWithDeviceFence('A', 'new-org', intent);
    assert.equal(f.actor.currentActorScope().orgId, 'new-org');
    assert.equal(JSON.parse(f.actual.getItem(AUTH)).bc_active_org.value, 'new-org');
  } finally { intent.release(); }
});

test('real recovery persists verified cookie/selection and binds only their actor', async () => {
  const f = await fixture(true); await f.workflow.recoverMobileOrganizationWithDeviceFence('A');
  assert.equal(JSON.parse(f.actual.getItem(AUTH)).bc_active_org.value, 'new-org');
  assert.equal(JSON.parse(f.actual.getItem(AUTH))['better-auth.session_token'].value, 'synthetic-A');
  assert.equal(JSON.parse(f.actual.getItem(SELECTION)).organizationId, 'new-org');
  assert.equal(f.actor.currentActorScope().orgId, 'new-org'); assert.equal(f.resumed.length, 1);
});
for (const bind of [false, true]) test(`late A recovery cannot persist over B (React bound ${bind})`, async () => {
  const f = await fixture(); let finish; f.api(() => new Promise(resolve => { finish = resolve; }));
  const recovery = f.workflow.recoverMobileOrganizationWithDeviceFence('A');
  for (let turn = 0; !finish && turn < 50; turn += 1) await Promise.resolve();
  assert.equal(typeof finish, 'function', 'Recovery should have started its authority request');
  f.replace(bind); const before = Array.from(f.map); finish(listed);
  await assert.rejects(recovery); assert.deepEqual(Array.from(f.map), before);
  assert.equal(f.writes.length, 0); assert.equal(f.actor.currentActorScope().userId, 'B'); assert.equal(f.resumed.length, 0);
});
test('real recovery commits its whole native batch before B can replace it', async () => {
  const f = await fixture(true); f.afterWrite((_key, _value, attempt) => { if (attempt === 2) queueMicrotask(() => f.replace()); });
  await assert.rejects(f.workflow.recoverMobileOrganizationWithDeviceFence('A'));
  assert.equal(f.writes.length, 6); assert.equal(JSON.parse(f.actual.getItem(AUTH))['better-auth.session_token'].value, 'synthetic-B');
  assert.equal(f.actor.currentActorScope().userId, 'B'); assert.equal(f.resumed.length, 0);
});
test('real selection restores both exact previous values after selection write failure', async () => {
  const f = await fixture(); f.api(async () => ({ ok: true, activeOrgId: 'new-org' }));
  f.beforeWrite((_key, _value, attempt) => { if (attempt === 2) throw new Error('Synthetic selection write failure'); });
  await assert.rejects(f.workflow.selectMobileOrganizationWithDeviceFence('A', 'new-org'), /previous workspace remains selected/);
  assert.equal(f.actual.getItem(AUTH), f.oldCookie); assert.equal(f.actual.getItem(SELECTION), f.oldSelection);
  assert.equal(f.actor.currentActorScope().orgId, 'old-org'); assert.equal(f.resumed.length, 1);
});
test('real rollback completes synchronously before B can sign in', async () => {
  const f = await fixture(true); f.api(async () => ({ ok: true, activeOrgId: 'new-org' }));
  let rollingBack = false; let rollbackWrites = 0;
  f.beforeWrite(key => { if (key === SELECTION && !rollingBack) { rollingBack = true; throw new Error('Synthetic failure'); } });
  f.afterWrite(key => { if (rollingBack && key.startsWith(AUTH) && ++rollbackWrites === 2) queueMicrotask(() => f.replace()); });
  await assert.rejects(f.workflow.selectMobileOrganizationWithDeviceFence('A', 'new-org'));
  assert.equal(rollbackWrites, 4); assert.equal(JSON.parse(f.actual.getItem(AUTH))['better-auth.session_token'].value, 'synthetic-B');
  assert.equal(f.actor.currentActorScope().userId, 'B'); assert.equal(f.resumed.length, 0);
});
test('failed rollback keeps actor isolated; next explicit authority request recovers', async () => {
  const f = await fixture(); f.api(async () => ({ ok: true, activeOrgId: 'new-org' }));
  f.beforeWrite((_key, _value, attempt) => { if (attempt === 2) throw new Error('Synthetic failure'); if (attempt === 3) return 'drop'; });
  await assert.rejects(f.workflow.selectMobileOrganizationWithDeviceFence('A', 'new-org'), error => error.code === 'workspace_state_unconfirmed');
  assert.equal(f.actor.currentActorScope(), null); assert.equal(f.resumed.length, 0);
  f.beforeWrite(() => {}); f.api(async () => listed);
  await f.workflow.recoverMobileOrganizationWithDeviceFence('A');
  assert.equal(f.actor.currentActorScope().orgId, 'new-org'); assert.equal(f.resumed.length, 1);
});
test('previous absence is not replaced by an asynchronous delete or pretend empty value', async () => {
  const f = await fixture(); f.map.delete(SELECTION); f.api(async () => ({ ok: true, activeOrgId: 'new-org' }));
  f.beforeWrite((_key, _value, attempt) => attempt === 1 ? 'drop' : undefined);
  await assert.rejects(f.workflow.selectMobileOrganizationWithDeviceFence('A', 'new-org'), error => error.code === 'workspace_state_unconfirmed');
  assert.equal(f.actor.currentActorScope(), null); assert.equal(f.resumed.length, 0);
  assert.equal(f.writes.some(([key, value]) => key === SELECTION && value === ''), false);
});

test('same-value early chunks from B cannot hide A workspace bytes in the completed B jar', async () => {
  const f = await fixture();
  const makeCookie = session => JSON.stringify({ bc_active_org: { value: 'old-org' },
    'better-auth.session_data': { value: 'x'.repeat(4800) }, 'better-auth.session_token': { value: session } });
  const old = makeCookie('synthetic-A'); const expectedB = makeCookie('synthetic-B');
  assert.equal(old.slice(0, 1800), expectedB.slice(0, 1800));
  await f.actual.setItem(AUTH, old); f.writes.length = 0;
  let signInB;
  f.duringStage(() => {
    if (signInB) return;
    signInB = f.actual.setItem(AUTH, expectedB);
  });
  await assert.rejects(f.workflow.recoverMobileOrganizationWithDeviceFence('A'));
  await signInB;
  assert.equal(f.actual.getItem(AUTH), expectedB);
  assert.equal(JSON.parse(f.actual.getItem(AUTH)).bc_active_org.value, 'old-org');
  assert.equal(f.resumed.length, 0);
});

for (const value of ['\u0001ba-chunks:invalid', '\u0001ba-chunks:2', '', '{}']) {
  test(`malformed or missing authentication fails closed before API/native writes (${JSON.stringify(value)})`, async () => {
    const f = await fixture(); f.map.set(AUTH, value);
    let apiCalls = 0; f.api(async () => { apiCalls += 1; return listed; });
    await assert.rejects(f.workflow.recoverMobileOrganizationWithDeviceFence('A'), error => error.code === 'workspace_state_unconfirmed');
    assert.equal(apiCalls, 0); assert.equal(f.writes.length, 0); assert.equal(f.resumed.length, 0);
  });
}

test('damaged auth after failed rollback carries an error scoped to its exact failed state', async () => {
  const f = await fixture(true);
  f.beforeWrite((key, _value, attempt) => {
    if (attempt === 2) throw new Error('Synthetic native chunk failure');
    if (key === AUTH && attempt >= 3) return 'drop';
  });
  let failure;
  try { await f.workflow.recoverMobileOrganizationWithDeviceFence('A'); } catch (error) { failure = error; }
  assert.equal(failure.code, 'workspace_state_unconfirmed');
  assert.equal(failure.storageStillCurrent(), true);
  assert.equal(f.actor.currentActorScope(), null); assert.equal(f.resumed.length, 0);
  f.replace(); assert.equal(failure.storageStillCurrent(), false);
});

test('failure while capturing the failed raw state remains typed and session scoped', async () => {
  const f = await fixture();
  f.beforeWrite((_key, _value, attempt) => { if (attempt === 2) throw new Error('Synthetic failure'); if (attempt === 3) return 'drop'; });
  f.beforeRead(() => { if (f.writes.length >= 4) throw new Error('Synthetic storage read failure'); });
  let failure;
  try { await f.workflow.recoverMobileOrganizationWithDeviceFence('A'); } catch (error) { failure = error; }
  assert.equal(failure.code, 'workspace_state_unconfirmed');
  assert.equal(failure.storageStillCurrent(), true);
  assert.equal(f.actor.currentActorScope(), null); assert.equal(f.resumed.length, 0);
  f.replace(); assert.equal(failure.storageStillCurrent(), false);
});
