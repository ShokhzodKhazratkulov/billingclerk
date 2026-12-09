#!/usr/bin/env node

import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ANDROID_PUSH_CONFIG_CONTRACT = 'android-push-config-v1';
export const MOBILE_PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

class AndroidPushConfigError extends Error {
  code = 'ANDROID_PUSH_CONFIG_INVALID';
  constructor(message) {
    super(`${ANDROID_PUSH_CONFIG_CONTRACT}: ${message}`);
    this.name = 'AndroidPushConfigError';
  }
}

function fail(message) {
  throw new AndroidPushConfigError(message);
}

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonempty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Never expose filesystem errors or parser excerpts: either can contain config values. */
async function readConfigJson(path, label) {
  let source;
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > 1024 * 1024) {
      fail(`${label} must be a readable JSON file smaller than 1 MB.`);
    }
    source = await readFile(path, 'utf8');
  } catch (error) {
    if (error instanceof AndroidPushConfigError) throw error;
    fail(`${label} is missing or unreadable.`);
  }
  try {
    const parsed = JSON.parse(source);
    if (!record(parsed)) fail(`${label} must contain a JSON object.`);
    return parsed;
  } catch (error) {
    if (error instanceof AndroidPushConfigError) throw error;
    fail(`${label} contains malformed JSON.`);
  }
}

/**
 * Validate local public Firebase application configuration before Android prebuild.
 * This does not inspect sender credentials, contact Firebase, or prove delivery.
 * Results deliberately contain no project identifiers, paths, app IDs, or API keys.
 */
export async function verifyAndroidPushConfig({
  projectRoot = MOBILE_PROJECT_ROOT,
  platform = 'android',
} = {}) {
  if (platform !== 'android') return { status: 'skipped', reason: 'not-android' };

  const config = await readConfigJson(resolve(projectRoot, 'app.json'), 'app.json');
  if (!record(config.expo)) fail('app.json must contain an expo object.');
  const expo = config.expo;
  const enabled = record(expo.extra) ? expo.extra.enablePushNotifications : undefined;
  if (enabled === false) return { status: 'skipped', reason: 'push-disabled' };
  if (enabled !== true) fail('expo.extra.enablePushNotifications must explicitly be true or false.');

  if (!record(expo.android) || !nonempty(expo.android.package)) {
    fail('Enabled Android push requires expo.android.package.');
  }
  if (!nonempty(expo.android.googleServicesFile)) {
    fail('Enabled Android push requires expo.android.googleServicesFile.');
  }
  const notificationPlugins = Array.isArray(expo.plugins)
    ? expo.plugins.filter((plugin) => plugin === 'expo-notifications' ||
      (Array.isArray(plugin) && plugin[0] === 'expo-notifications'))
    : [];
  if (notificationPlugins.length !== 1 || !Array.isArray(notificationPlugins[0]) ||
    !record(notificationPlugins[0][1]) || notificationPlugins[0][1].defaultChannel !== 'dispatch') {
    fail('Enabled Android push requires one expo-notifications plugin with defaultChannel dispatch.');
  }

  const firebase = await readConfigJson(
    resolve(projectRoot, expo.android.googleServicesFile),
    'expo.android.googleServicesFile'
  );
  if (!record(firebase.project_info) || !nonempty(firebase.project_info.project_number)) {
    fail('Google services configuration requires project_info.project_number.');
  }
  if (!nonempty(firebase.project_info.project_id)) {
    fail('Google services configuration requires project_info.project_id.');
  }
  const clients = Array.isArray(firebase.client) ? firebase.client : [];
  const matches = clients.filter((client) => record(client) && record(client.client_info) &&
    record(client.client_info.android_client_info) &&
    client.client_info.android_client_info.package_name === expo.android.package);
  if (matches.length !== 1) {
    fail('Google services configuration must contain exactly one Android client matching expo.android.package.');
  }
  const client = matches[0];
  if (!nonempty(client.client_info.mobilesdk_app_id)) {
    fail('The matching Android client requires client_info.mobilesdk_app_id.');
  }
  if (!Array.isArray(client.api_key) || !client.api_key.some((key) => record(key) && nonempty(key.current_key))) {
    fail('The matching Android client requires a nonempty api_key.current_key.');
  }
  return { status: 'verified' };
}

// macOS may pass /var/... while import.meta.url resolves /private/var/....
// Comparing unresolved spelling would skip the guard and exit successfully.
const isEntrypoint = process.argv[1] &&
  await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  try {
    const result = await verifyAndroidPushConfig({ platform: process.env.EAS_BUILD_PLATFORM || 'android' });
    const outcome = result.status === 'verified'
      ? 'Android push application configuration verified.'
      : result.reason === 'push-disabled'
        ? 'Push is explicitly disabled; Firebase validation skipped.'
        : 'Not an Android build; Firebase validation skipped.';
    process.stdout.write(`${ANDROID_PUSH_CONFIG_CONTRACT}: ${outcome}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof AndroidPushConfigError
      ? error.message : `${ANDROID_PUSH_CONFIG_CONTRACT}: Configuration validation failed.`}\n`);
    process.exitCode = 1;
  }
}
