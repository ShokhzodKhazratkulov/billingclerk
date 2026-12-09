#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { existsSync, symlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// 1. Ensure root node_modules exists so shared monorepo imports resolve dependencies in EAS Build.
const mobileDir = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const repoRootDir = resolve(mobileDir, '..', '..');
const rootNodeModules = resolve(repoRootDir, 'node_modules');
const mobileNodeModules = resolve(mobileDir, 'node_modules');

if (!existsSync(rootNodeModules) && existsSync(mobileNodeModules)) {
  try {
    symlinkSync(mobileNodeModules, rootNodeModules);
    console.log('[eas-post-install] Symlinked mobile node_modules to repo root node_modules.');
  } catch (err) {
    console.warn('[eas-post-install] Unable to symlink node_modules:', err);
  }
}

function runStep(command, args) {
  console.log(`[eas-post-install] Running: ${command} ${args.join(' ')}`);
  execFileSync(command, args, { stdio: 'inherit', cwd: mobileDir });
}

// 2. TypeScript typecheck
runStep('npm', ['run', 'typecheck']);

// 3. LOC ceiling verification
runStep('npm', ['run', 'check:loc']);

// 4. Platform-specific verification (iOS release pins are only for iOS builds)
if (process.env.EAS_BUILD_PLATFORM !== 'android') {
  runStep('npm', ['run', 'verify:ios:pins']);
} else {
  runStep('npm', ['run', 'verify:android:push']);
}

// 5. Legal copy marker verification
runStep('npm', ['run', 'verify:owner:copy']);

// 6. PTI artwork is decoded and mapped on BOTH iOS and Android builders.
runStep('npm', ['run', 'verify:pti:assets']);
