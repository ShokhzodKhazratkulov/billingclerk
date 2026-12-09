import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseSetCookieHeader } from 'better-auth/cookies';
import { safeJSONParse } from '@better-auth/core/utils/json';

// Actual app helpers and installed Better Auth SDK. Native I/O and HTTP are fake.
const root = fileURLToPath(new URL('..', import.meta.url));
const req = createRequire(new URL('../package.json', import.meta.url));
const ts = req('typescript');
const sdk = fs.readFileSync(req.resolve('@better-auth/expo/client'), 'utf8');
assert.ok(sdk.includes('function normalizeCookieName(') && sdk.includes('const expoClient ='));
assert.ok(sdk.includes('function getSetCookie(') && sdk.includes('function getCookie('));
const storageAdapter = vm.runInNewContext(`${sdk.slice(sdk.indexOf('function normalizeCookieName('), sdk.indexOf('const expoClient ='))}; storageAdapter`, { console });
const getSetCookie = vm.runInNewContext(`${sdk.slice(sdk.indexOf('function getSetCookie('), sdk.indexOf('function getCookie('))}; getSetCookie`, {
  parseSetCookieHeader$1: parseSetCookieHeader, safeJSONParse,
});
const AUTH = 'billingclerk_cookie';
const SELECTION = 'billingclerk_active_workspace_v1';
const DEVICE = 'billingclerk.mobile.device-id.v1';
const oldActor = { userId: 'A', orgId: 'old-org' };
const granted = { status: 'granted', granted: true, canAskAgain: true, expires: 'never' };
const denied = { status: 'denied', granted: false, canAskAgain: false, expires: 'never' };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function until(predicate) {
  for (let turn = 0; !predicate() && turn < 100; turn += 1) await Promise.resolve();
  assert.ok(predicate(), 'Expected async registration stage to be reached');
}
async function fixture() {
  const map = new Map([[DEVICE, 'synthetic-installation']]);
  const requests = [];
  let permission = granted; let tokenCalls = 0; let permissionPrompts = 0;
  let token = async () => ({ data: `ExpoPushToken[synthetic-${++tokenCalls}]` });
  let beforeWrite = () => {}; let beforeReadAsync = async () => {};
  const refused = new Error('Selection refused');
  let selection = async () => { throw refused; };
  let failRestore = false; let active = false;
  const native = {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => { if (beforeWrite(key, value) !== 'drop') map.set(key, value); },
    getItemAsync: async key => { await beforeReadAsync(key); return map.get(key) ?? null; },
    setItemAsync: async (key, value) => { map.set(key, value); },
  };
  const cache = new Map();
  let cardScope = oldActor; let renderCard; let card; let unsubscribeCard;
  const fakeReact = {
    ...req('react'), useCallback: callback => callback, useMemo: callback => callback(),
    useState: value => [value, () => {}], useRef: value => ({ current: value }), useEffect: () => {},
    useSyncExternalStore: (subscribe, snapshot) => {
      // Retain the same mounted subscription across render updates.
      unsubscribeCard ??= subscribe(() => { card = renderCard(); });
      return snapshot();
    },
  };
  const api = async (url, _schema, options) => {
    const body = options?.body ? JSON.parse(options.body) : null;
    requests.push({ url, method: options?.method, body });
    if (url === '/api/organizations') return selection();
    if (failRestore && options.method === 'PUT' && body.registrationSequence > 1) throw new TypeError('Network request failed');
    active = options.method === 'PUT' && body.expoPushToken !== null;
    return {};
  };
  function load(name, parent = path.join(root, 'src/lib/index.ts')) {
    if (name === 'expo-secure-store') return native;
    if (name === '@better-auth/expo/client') return { storageAdapter, getSetCookie };
    if (name === 'expo-constants') return { __esModule: true, default: { expoConfig: { version: '1.0.0', extra: { enablePushNotifications: true } }, easConfig: { projectId: 'synthetic-project' } } };
    if (name === 'expo-device') return { isDevice: true };
    if (name === 'expo-notifications') return {
      AndroidImportance: { HIGH: 4 }, setNotificationChannelAsync: async () => {},
      getPermissionsAsync: async () => permission,
      requestPermissionsAsync: async () => { permissionPrompts += 1; return permission; },
      getExpoPushTokenAsync: (...args) => token(...args),
    };
    if (name === 'react') return fakeReact;
    if (name === 'react-native') return { Platform: { OS: 'android' }, StyleSheet: { create: value => value }, Text: 'Text', View: 'View', AppState: {} };
    if (name === 'expo-linking') return { openSettings: async () => {} };
    if (name === '@/design') return { FieldPressable: 'FieldPressable', mobileLayout: { minimumTouchTarget: 44 }, mobileSpacing: { 3: 12, 4: 16 }, mobileRadius: { pill: 99 }, mobileTypography: {} };
    if (name === '@/providers/app-provider') return { useApp: () => ({ isDemo: false, needsAuth: false, profile: { id: cardScope.userId, organizationId: cardScope.orgId } }) };
    if (name === './api' || name === '@/lib/api') return { apiRequest: api, apiRequestWithDeadline: api };
    if (name === '@/lib/schemas') return {};
    if (!name.startsWith('./') && !name.startsWith('@/')) return req(name);
    let file = name.startsWith('@/') ? path.join(root, 'src', name.slice(2)) : path.resolve(path.dirname(parent), name);
    file += fs.existsSync(file + '.tsx') ? '.tsx' : '.ts';
    if (cache.has(file)) return cache.get(file);
    const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
    } }).outputText;
    const exports = {}; cache.set(file, exports);
    vm.runInNewContext(code, { exports, require: name => load(name, file), console: { ...console, warn() {} }, Promise, setTimeout, clearTimeout, Error, TypeError }, { filename: file });
    return exports;
  }
  const actual = storageAdapter(native);
  await actual.setItem(AUTH, JSON.stringify({ 'better-auth.session_token': { value: 'synthetic-A' }, bc_active_org: { value: 'old-org' } }));
  await actual.setItem(SELECTION, JSON.stringify({ userId: 'A', organizationId: 'old-org' }));
  const actor = load('./actor-scope'); const session = load('./workspace-session');
  actor.bindActorScope(oldActor); session.bindWorkspaceSession('A', 'session-A');
  const registration = load('./notification-registration');
  const devices = load('./mobile-device-client'); const workflow = load('./mobile-workspace-notifications');
  const Card = load('@/components/notification-settings-card').NotificationSettingsCard;
  renderCard = () => Card({ palette: {} }); card = renderCard();
  assert.equal(await registration.registerCurrentNotificationState(), 'enabled');
  return {
    map, actual, actor, session, registration, devices, workflow, requests, refused,
    label: () => card.props.accessibilityLabel,
    active: () => active, tokenCalls: () => tokenCalls, permissionPrompts: () => permissionPrompts,
    token: fn => { token = fn; }, permission: value => { permission = value; },
    selection: fn => { selection = fn; }, failRestore: value => { failRestore = value; },
    beforeWrite: fn => { beforeWrite = fn; }, beforeReadAsync: fn => { beforeReadAsync = fn; },
    replace: (bind = true) => {
      map.set(AUTH, JSON.stringify({ 'better-auth.session_token': { value: 'synthetic-B' }, bc_active_org: { value: 'B-org' } }));
      if (bind) {
        actor.bindActorScope({ userId: 'B', orgId: 'B-org' }); session.bindWorkspaceSession('B', 'session-B');
        cardScope = { userId: 'B', orgId: 'B-org' }; card = renderCard();
      }
    },
    close: () => unsubscribeCard(),
  };
}

test('failed switch restores fresh token at a higher sequence and updates mounted Settings', async () => {
  const f = await fixture();
  try {
    assert.match(f.label(), /^Dispatch alerts on\./);
    const pending = deferred(); let tokenStarted = false;
    f.token(() => { tokenStarted = true; return pending.promise; });
    const switching = f.workflow.selectMobileOrganizationWithDeviceFence('A', 'new-org');
    await until(() => tokenStarted);
    assert.equal(f.active(), false); assert.equal(f.label(), 'Checking notification status');
    pending.resolve({ data: 'ExpoPushToken[refreshed]' });
    await assert.rejects(switching, error => error === f.refused);
    assert.equal(f.active(), true); assert.equal(f.actor.currentActorScope().orgId, 'old-org');
    assert.deepEqual(f.requests.map(row => row.method), ['PUT', 'DELETE', 'POST', 'PUT']);
    assert.deepEqual(f.requests.filter(row => row.method !== 'POST').map(row => row.body.registrationSequence), [1, 2, 3]);
    assert.equal(f.requests.at(-1).body.expoPushToken, 'ExpoPushToken[refreshed]');
    assert.equal(f.permissionPrompts(), 0); assert.match(f.label(), /^Dispatch alerts on\./);
    assert.equal(f.registration.notificationRegistrationSnapshot(oldActor), 'enabled');
  } finally { f.close(); }
});

test('unconfirmed SDK rollback keeps registration suspended and cannot claim alerts on', async () => {
  const f = await fixture(); let writes = 0;
  try {
    f.selection(async () => ({ ok: true, activeOrgId: 'new-org' }));
    f.beforeWrite(() => { writes += 1; if (writes === 2) throw new Error('Synthetic write failure'); if (writes === 3) return 'drop'; });
    await assert.rejects(f.workflow.selectMobileOrganizationWithDeviceFence('A', 'new-org'), error => error.code === 'workspace_state_unconfirmed');
    assert.equal(f.actor.currentActorScope(), null); assert.equal(f.active(), false);
    assert.deepEqual(f.requests.map(row => row.method), ['PUT', 'DELETE', 'POST']);
    assert.equal(f.tokenCalls(), 1); assert.equal(f.devices.beginMobileDeviceRegistration(oldActor), null);
    assert.doesNotMatch(f.label(), /^Dispatch alerts on/);
  } finally { f.close(); }
});

for (const stage of ['token', 'metadata']) for (const bind of [false, true]) {
  test(`replacement fences restoration during ${stage}, React bound ${bind}`, async () => {
    const f = await fixture(); const pending = deferred(); let reached = false;
    try {
      if (stage === 'token') f.token(() => { reached = true; return pending.promise; });
      else {
        let reads = 0;
        f.beforeReadAsync(async key => { if (key === DEVICE && ++reads === 2) { reached = true; await pending.promise; } });
      }
      const switching = f.workflow.selectMobileOrganizationWithDeviceFence('A', 'new-org');
      await until(() => reached); f.replace(bind); const afterReplacement = Array.from(f.map);
      pending.resolve({ data: 'ExpoPushToken[late-A]' });
      await assert.rejects(switching, error => error === f.refused);
      assert.deepEqual(Array.from(f.map), afterReplacement);
      assert.deepEqual(f.requests.map(row => row.method), ['PUT', 'DELETE', 'POST']);
      assert.equal(f.active(), false); assert.notEqual(f.registration.notificationRegistrationSnapshot(oldActor), 'enabled');
      if (bind) assert.equal(f.actor.currentActorScope().userId, 'B');
    } finally { f.close(); }
  });
}

test('revoked permission restores null token without prompting or reusing old token', async () => {
  const f = await fixture();
  try {
    f.permission(denied);
    await assert.rejects(f.workflow.selectMobileOrganizationWithDeviceFence('A', 'new-org'), error => error === f.refused);
    assert.equal(f.requests.at(-1).body.expoPushToken, null); assert.equal(f.requests.at(-1).body.registrationSequence, 3);
    assert.equal(f.active(), false); assert.equal(f.tokenCalls(), 1); assert.equal(f.permissionPrompts(), 0);
    assert.match(f.label(), /^Notifications off\./);
  } finally { f.close(); }
});

test('restorative PUT failure leaves mounted Settings retryable and preserves selection refusal', async () => {
  const f = await fixture();
  try {
    f.failRestore(true);
    await assert.rejects(f.workflow.selectMobileOrganizationWithDeviceFence('A', 'new-org'), error => error === f.refused);
    assert.equal(f.active(), false); assert.match(f.label(), /^Dispatch alerts need attention\./);
    assert.equal(f.registration.notificationRegistrationSnapshot(oldActor), 'retry');
    f.failRestore(false);
    assert.equal(await f.registration.refreshNotificationRegistration(false, oldActor), 'enabled');
    assert.equal(f.active(), true); assert.match(f.label(), /^Dispatch alerts on\./);
    assert.equal(f.permissionPrompts(), 0); assert.equal(f.requests.at(-1).body.registrationSequence, 4);
  } finally { f.close(); }
});

test('successful switch resumes once and new workspace registration stays valid', async () => {
  const f = await fixture(); let resumes = 0;
  const unsubscribe = f.devices.subscribeMobileDeviceRegistration(() => {
    if (f.actor.currentActorScope()?.orgId === 'new-org') resumes += 1;
  });
  try {
    f.selection(async () => ({ ok: true, activeOrgId: 'new-org' }));
    assert.equal(await f.workflow.selectMobileOrganizationWithDeviceFence('A', 'new-org'), 'new-org');
    assert.deepEqual(f.requests.map(row => row.method), ['PUT', 'DELETE', 'POST']);
    assert.equal(resumes, 1);
    assert.equal(await f.registration.registerCurrentNotificationState(), 'enabled');
    assert.equal(f.registration.notificationRegistrationSnapshot({ userId: 'A', orgId: 'new-org' }), 'enabled');
    assert.equal(f.requests.at(-1).body.registrationSequence, 3);
  } finally { unsubscribe(); f.close(); }
});
