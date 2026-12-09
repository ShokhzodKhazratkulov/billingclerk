import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { verifyAndroidPushConfig } from './verify-android-push-config.mjs';

function appConfig() {
  return { expo: {
    extra: { enablePushNotifications: true },
    android: { package: 'com.example.haulspan.test', googleServicesFile: './google-services.json' },
    plugins: [['expo-notifications', { defaultChannel: 'dispatch' }]],
  } };
}

function googleConfig() {
  return {
    project_info: { project_number: '123456789', project_id: 'fixture-project' },
    client: [{
      client_info: {
        mobilesdk_app_id: '1:123456789:android:fixture',
        android_client_info: { package_name: 'com.example.haulspan.test' },
      },
      api_key: [{ current_key: 'fixture-public-api-key-do-not-log' }],
    }],
  };
}

async function fixture(t, app = appConfig(), google = googleConfig()) {
  const projectRoot = await mkdtemp(join(tmpdir(), 'android-push-config-'));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  await writeFile(join(projectRoot, 'app.json'), typeof app === 'string' ? app : JSON.stringify(app));
  if (google !== null) await writeFile(join(projectRoot, 'google-services.json'), typeof google === 'string' ? google : JSON.stringify(google));
  return projectRoot;
}

test('verifies the matching client without returning identifiers or keys', async (t) => {
  const projectRoot = await fixture(t);
  assert.deepEqual(await verifyAndroidPushConfig({ projectRoot }), { status: 'verified' });
});

test('non-Android builds explicitly skip without requiring local configuration', async () => {
  assert.deepEqual(await verifyAndroidPushConfig({ projectRoot: '/path/that/does/not/exist', platform: 'ios' }), {
    status: 'skipped', reason: 'not-android',
  });
});

test('explicitly disabled push skips Firebase and channel requirements', async (t) => {
  const projectRoot = await fixture(t, { expo: { extra: { enablePushNotifications: false } } }, null);
  assert.deepEqual(await verifyAndroidPushConfig({ projectRoot }), { status: 'skipped', reason: 'push-disabled' });
});

test('missing or non-boolean enablement is not a silent disable', async (t) => {
  for (const value of [undefined, 'true', 1, null]) {
    const app = appConfig();
    app.expo.extra.enablePushNotifications = value;
    const projectRoot = await fixture(t, app);
    await assert.rejects(verifyAndroidPushConfig({ projectRoot }), /must explicitly be true or false/);
  }
});

test('missing, malformed, and non-object app configuration fail clearly', async (t) => {
  const absent = await fixture(t);
  await rm(join(absent, 'app.json'));
  await assert.rejects(verifyAndroidPushConfig({ projectRoot: absent }), /app.json is missing or unreadable/);
  for (const app of ['not JSON with private marker', '[]', { wrong: {} }]) {
    const projectRoot = await fixture(t, app);
    await assert.rejects(verifyAndroidPushConfig({ projectRoot }), /app.json/);
  }
});

test('requires a readable Google JSON file, not a directory or malformed JSON', async (t) => {
  const absent = await fixture(t, appConfig(), null);
  await assert.rejects(verifyAndroidPushConfig({ projectRoot: absent }), /googleServicesFile is missing or unreadable/);
  await mkdir(join(absent, 'google-services.json'));
  await assert.rejects(verifyAndroidPushConfig({ projectRoot: absent }), /must be a readable JSON file/);
  const malformed = await fixture(t, appConfig(), '{"api_key":"do-not-print"');
  await assert.rejects(verifyAndroidPushConfig({ projectRoot: malformed }), (error) => {
    assert.equal(error.code, 'ANDROID_PUSH_CONFIG_INVALID');
    assert.match(error.message, /malformed JSON/);
    assert.doesNotMatch(error.message, /do-not-print/);
    return true;
  });
});

test('requires the declared Android package and Google configuration path', async (t) => {
  for (const field of ['package', 'googleServicesFile']) {
    const app = appConfig();
    app.expo.android[field] = ' ';
    const projectRoot = await fixture(t, app);
    await assert.rejects(verifyAndroidPushConfig({ projectRoot }), new RegExp(`expo.android.${field}`));
  }
});

test('rejects missing, mismatched, and duplicate matching Android clients', async (t) => {
  const mismatch = googleConfig();
  mismatch.client[0].client_info.android_client_info.package_name = 'com.someone.else';
  const duplicate = googleConfig();
  duplicate.client.push(structuredClone(duplicate.client[0]));
  for (const google of [mismatch, duplicate, { ...googleConfig(), client: [] }, { ...googleConfig(), client: null }]) {
    const projectRoot = await fixture(t, appConfig(), google);
    await assert.rejects(verifyAndroidPushConfig({ projectRoot }), /exactly one Android client matching/);
  }
});

test('selects the matching client rather than borrowing another app ID or API key', async (t) => {
  const google = googleConfig();
  const other = structuredClone(google.client[0]);
  other.client_info.android_client_info.package_name = 'com.someone.else';
  google.client.unshift(other);
  delete google.client[1].api_key;
  const projectRoot = await fixture(t, appConfig(), google);
  await assert.rejects(verifyAndroidPushConfig({ projectRoot }), /matching Android client requires a nonempty api_key.current_key/);
});

test('requires nonempty project number, project ID, app ID, and API key', async (t) => {
  const cases = [
    [(google) => { google.project_info.project_number = ''; }, /project_number/],
    [(google) => { google.project_info.project_id = ' '; }, /project_id/],
    [(google) => { google.client[0].client_info.mobilesdk_app_id = null; }, /mobilesdk_app_id/],
    [(google) => { google.client[0].api_key = [{ current_key: '' }]; }, /api_key.current_key/],
  ];
  for (const [mutate, message] of cases) {
    const google = googleConfig();
    mutate(google);
    const projectRoot = await fixture(t, appConfig(), google);
    await assert.rejects(verifyAndroidPushConfig({ projectRoot }), message);
  }
});

test('requires exactly one notifications plugin with the dispatch channel', async (t) => {
  for (const plugins of [[], ['expo-notifications'], [['expo-notifications', { defaultChannel: 'other' }]],
    ['expo-notifications', ['expo-notifications', { defaultChannel: 'dispatch' }]]]) {
    const app = appConfig();
    app.expo.plugins = plugins;
    const projectRoot = await fixture(t, app);
    await assert.rejects(verifyAndroidPushConfig({ projectRoot }), /defaultChannel dispatch/);
  }
});

test('CLI resolves its project locally and reports only safe failure text', async (t) => {
  const google = googleConfig();
  google.client[0].client_info.android_client_info.package_name = 'do-not-log-this-package';
  const projectRoot = await fixture(t, appConfig(), google);
  const scriptDir = join(projectRoot, 'scripts');
  await mkdir(scriptDir);
  const filename = 'verify-android-push-config.mjs';
  const script = join(scriptDir, filename);
  await copyFile(join(dirname(fileURLToPath(import.meta.url)), filename), script);
  const result = spawnSync(process.execPath, [script], {
    cwd: tmpdir(), encoding: 'utf8', env: { ...process.env, EAS_BUILD_PLATFORM: 'android' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /exactly one Android client matching/);
  assert.equal(result.stdout, '');
  assert.doesNotMatch(result.stderr, /do-not-log-this-package|fixture-public-api-key|fixture-project|123456789/);
});
