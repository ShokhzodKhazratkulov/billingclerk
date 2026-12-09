import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

function linuxRunningProcesses() {
  const result = spawnSync('/bin/ps', ['-axo', 'pid=,pgid=,stat='], {
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
    timeout: 5_000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.split('\n').flatMap((line) => {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)/);
    if (!match || /^[ZX]/i.test(match[3])) return [];
    return [{ pid: Number(match[1]), groupPid: Number(match[2]) }];
  });
}

function processTargetIsGone(target) {
  if (process.platform === 'linux') {
    const processes = linuxRunningProcesses();
    return target < 0
      ? !processes.some(({ groupPid }) => groupPid === -target)
      : !processes.some(({ pid }) => pid === target);
  }
  try {
    process.kill(target, 0);
    return false;
  } catch (cause) {
    if (cause.code === 'ESRCH') return true;
    throw cause;
  }
}

export function processIsGone(pid) {
  return processTargetIsGone(pid);
}

export function processGroupIsGone(groupPid) {
  return processTargetIsGone(-groupPid);
}
