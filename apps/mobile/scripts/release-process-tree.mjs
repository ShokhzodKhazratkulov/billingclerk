import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';

import { releaseError } from './release-guard-errors.mjs';

export const PROCESS_TERMINATION_GRACE_MS = 250;
export const PROCESS_KILL_CONFIRMATION_MS = 2_000;
// `ps eww -axo` includes every process environment. On 2026-09-11 the loaded
// host returned 4.40 MB in 128ms: the old 4 MiB limit failed with ENOBUFS even
// outside the test run. Keep headroom without accepting truncated discovery.
// Earlier idle reads reached 887ms, so retain the 5s timeout as well.
const PROCESS_LIST_TIMEOUT_MS = 5_000;
const PROCESS_LIST_MAX_BUFFER = 16 * 1024 * 1024;
export const PROCESS_MARKER_PREFIX = 'BILLINGCLERK_RELEASE_TREE_';

export const validPid = (value) => Number.isInteger(value) && value > 0;
export function childEnvironment(env, marker) {
  const inheritedMarkers = Object.fromEntries(
    Object.entries(process.env).filter(([name]) =>
      name.startsWith(PROCESS_MARKER_PREFIX))
  );
  return { ...(env ?? process.env), ...inheritedMarkers, [marker]: '1' };
}
const linuxProcessMissing = (cause) =>
  cause?.code === 'ENOENT' || cause?.code === 'ESRCH';

export function parseLinuxProcessStat(stat) {
  const commandEnd = stat.lastIndexOf(')');
  if (commandEnd < 0) return undefined;
  const fields = stat.slice(commandEnd + 2).trim().split(/\s+/);
  const parentPid = Number(fields[1]);
  const groupPid = Number(fields[2]);
  if (
    !fields[0] ||
    !Number.isInteger(parentPid) ||
    parentPid < 0 ||
    !validPid(groupPid)
  ) {
    return undefined;
  }
  return { state: fields[0], parentPid, groupPid };
}
function linuxProcessState(pid, procRoot = '/proc') {
  try {
    return parseLinuxProcessStat(
      readFileSync(`${procRoot}/${pid}/stat`, 'utf8')
    );
  } catch (cause) {
    if (linuxProcessMissing(cause)) return null;
    return undefined;
  }
}
function linuxProcessOwnedBy(pid, uid, procRoot = '/proc') {
  try {
    return statSync(`${procRoot}/${pid}`).uid === uid;
  } catch (cause) {
    if (linuxProcessMissing(cause)) return null;
    return undefined;
  }
}
function linuxProcessGroupHasLiveMember(groupPid) {
  let entries;
  try {
    entries = readdirSync('/proc');
  } catch {
    return undefined;
  }
  const uid = process.getuid?.();
  let inspectionIncomplete = false;
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    if (Number.isInteger(uid)) {
      const owned = linuxProcessOwnedBy(Number(entry), uid);
      if (owned === null || owned === false) continue;
      if (owned === undefined) {
        inspectionIncomplete = true;
        continue;
      }
    }
    const status = linuxProcessState(Number(entry));
    if (status === undefined) {
      inspectionIncomplete = true;
      continue;
    }
    if (
      status !== null &&
      status.groupPid === groupPid &&
      !/^[ZX]$/i.test(status.state)
    ) {
      return true;
    }
  }
  return inspectionIncomplete ? undefined : false;
}
export function readLinuxProcessTable(
  marker,
  { procRoot = '/proc', uid = process.getuid?.() } = {}
) {
  if (!Number.isInteger(uid)) {
    throw releaseError(
      'IOS_RELEASE_PROCESS_DISCOVERY',
      'Could not determine the current Linux user for process discovery.'
    );
  }
  let entries;
  try {
    entries = readdirSync(procRoot);
  } catch (cause) {
    throw releaseError(
      'IOS_RELEASE_PROCESS_DISCOVERY',
      'Could not inspect Linux process metadata.',
      cause
    );
  }
  const rows = new Map();
  let incompleteReason;
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    const owned = linuxProcessOwnedBy(pid, uid, procRoot);
    if (owned === null || owned === false) continue;
    if (owned === undefined) {
      incompleteReason ??= 'process-directory ownership';
      continue;
    }
    const status = linuxProcessState(pid, procRoot);
    if (status === null) continue;
    if (status === undefined) {
      incompleteReason ??= 'process stat parsing';
      continue;
    }
    const row = {
      pid,
      parentPid: status.parentPid,
      groupPid: status.groupPid,
      marked: false,
    };
    if (/^[ZX]$/i.test(status.state)) {
      rows.set(pid, row);
      continue;
    }
    let marked;
    try {
      const environment = readFileSync(
        `${procRoot}/${pid}/environ`, 'utf8'
      );
      marked = environment.split('\0').includes(`${marker}=1`);
    } catch (cause) {
      if (linuxProcessMissing(cause)) continue;
      if (cause?.code === 'EACCES' || cause?.code === 'EPERM') {
        // Linux can deny environ for unrelated non-dumpable processes owned by
        // this UID. Keep their readable stat row for descendant traversal;
        // only the unavailable marker evidence is omitted.
        rows.set(pid, row);
        continue;
      }
      incompleteReason ??= `process environment (${cause?.code ?? 'unknown'})`;
      continue;
    }
    rows.set(pid, { ...row, marked });
  }
  if (incompleteReason) {
    throw releaseError(
      'IOS_RELEASE_PROCESS_DISCOVERY',
      `Linux process metadata was incomplete during ${incompleteReason}.`
    );
  }
  if (rows.size === 0) {
    throw releaseError(
      'IOS_RELEASE_PROCESS_DISCOVERY',
      'The process table was empty while inspecting subprocess descendants.'
    );
  }
  return rows;
}
export function processTargetExists(target) {
  if (!Number.isInteger(target) || target === 0) return false;
  try {
    process.kill(target, 0);
  } catch (cause) {
    return cause?.code !== 'ESRCH';
  }
  if (process.platform !== 'linux') return true;
  if (target < 0) {
    return linuxProcessGroupHasLiveMember(-target) ?? true;
  }
  const status = linuxProcessState(target);
  if (status === undefined) return true;
  return status !== null && !/^[ZX]$/i.test(status.state);
}
export function processTreeExists(child) {
  if (!validPid(child?.pid)) return false;
  const targets = process.platform === 'win32'
    ? [child.pid] : [-child.pid, child.pid];
  return targets.some(processTargetExists);
}
export function readUnixProcessTable(
  marker,
  { platform = process.platform, runProcess = spawnSync } = {}
) {
  if (platform === 'linux') {
    return readLinuxProcessTable(marker);
  }
  const result = runProcess('/bin/ps', [
    'eww', '-axo', 'pid=,ppid=,pgid=,command=',
  ], {
    encoding: 'utf8',
    killSignal: 'SIGKILL',
    maxBuffer: PROCESS_LIST_MAX_BUFFER,
    timeout: PROCESS_LIST_TIMEOUT_MS,
  });
  let failure = result.error;
  if (!failure && result.status !== 0) {
    failure = Object.assign(
      new Error('/bin/ps failed while inspecting subprocess descendants.'),
      {
        code: result.status,
        signal: result.signal,
        stderr: result.stderr,
      }
    );
  }
  if (failure) {
    throw releaseError(
      'IOS_RELEASE_PROCESS_DISCOVERY',
      'Could not inspect subprocess descendants before termination.',
      failure
    );
  }
  const rows = new Map();
  for (const line of result.stdout.split('\n')) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)(?:\s|$)/);
    if (!match) continue;
    const [, pidText, parentPidText, groupPidText] = match;
    const pid = Number(pidText);
    rows.set(pid, {
      pid,
      parentPid: Number(parentPidText),
      groupPid: Number(groupPidText),
      marked: line.includes(`${marker}=1`),
    });
  }
  if (rows.size === 0) {
    throw releaseError(
      'IOS_RELEASE_PROCESS_DISCOVERY',
      'The process table was empty while inspecting subprocess descendants.'
    );
  }
  return rows;
}
function discoverUnixProcessTargets(rootPid, marker) {
  const rows = readUnixProcessTable(marker);
  const childrenByParent = new Map();
  for (const row of rows.values()) {
    const children = childrenByParent.get(row.parentPid) ?? [];
    children.push(row);
    childrenByParent.set(row.parentPid, children);
  }
  const targets = new Map();
  const pending = [{ pid: rootPid, depth: 0 }];
  const visited = new Set();
  while (pending.length > 0) {
    const current = pending.shift();
    if (visited.has(current.pid)) continue;
    visited.add(current.pid);
    const row = rows.get(current.pid);
    if (row) {
      targets.set(row.pid, {
        pid: row.pid, groupPid: row.groupPid, depth: current.depth,
      });
    }
    for (const child of childrenByParent.get(current.pid) ?? []) {
      pending.push({ pid: child.pid, depth: current.depth + 1 });
    }
  }
  for (const row of rows.values()) {
    if (row.marked && !targets.has(row.pid)) {
      targets.set(row.pid, {
        pid: row.pid,
        groupPid: row.groupPid,
        depth: 1,
      });
    }
  }
  return { ownGroupPid: rows.get(process.pid)?.groupPid, targets };
}
function signalUnixProcessTargets(targets, ownGroupPid, signal) {
  const errors = [];
  const groups = new Map();
  for (const target of targets.values()) {
    if (!validPid(target.groupPid) || target.groupPid === ownGroupPid) continue;
    groups.set(
      target.groupPid,
      Math.max(groups.get(target.groupPid) ?? 0, target.depth)
    );
  }
  const signaledGroups = new Set();
  const deepestGroups = [...groups].sort((left, right) => right[1] - left[1]);
  for (const [groupPid] of deepestGroups) {
    try {
      process.kill(-groupPid, signal);
      signaledGroups.add(groupPid);
    } catch (cause) {
      if (cause?.code !== 'ESRCH') errors.push(cause);
    }
  }
  for (const target of [...targets.values()].sort(
    (left, right) => right.depth - left.depth
  )) {
    if (target.pid === process.pid || signaledGroups.has(target.groupPid)) {
      continue;
    }
    try {
      process.kill(target.pid, signal);
    } catch (cause) {
      if (cause?.code !== 'ESRCH') errors.push(cause);
    }
  }
  return errors;
}
function unixProcessTargetsExist(targets, ownGroupPid) {
  for (const target of targets.values()) {
    if (
      validPid(target.groupPid) &&
      target.groupPid !== ownGroupPid &&
      processTargetExists(-target.groupPid)
    ) {
      return true;
    }
    if (target.pid !== process.pid && processTargetExists(target.pid)) {
      return true;
    }
  }
  return false;
}
const wait = (milliseconds) =>
  new Promise((resolveWait) => setTimeout(resolveWait, milliseconds));
export async function settleWithin(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((resolveTimeout) => {
    timer = setTimeout(() => resolveTimeout(null), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
async function waitForExit(exists, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (exists() && Date.now() < deadline) {
    await wait(Math.min(25, Math.max(1, deadline - Date.now())));
  }
  return !exists();
}
export function releaseChildHandles(child) {
  child.stdin?.destroy();
  child.stdout?.destroy();
  child.stderr?.destroy();
  child.unref?.();
}
export async function terminateProcessTree(
  child,
  {
    graceMs = PROCESS_TERMINATION_GRACE_MS,
    confirmationMs = PROCESS_KILL_CONFIRMATION_MS,
  } = {},
  marker
) {
  if (!validPid(child?.pid)) return;
  if (process.platform === 'win32') {
    if (!processTreeExists(child)) return;
    const result = spawnSync('taskkill', [
      '/PID', String(child.pid), '/T', '/F',
    ], {
      encoding: 'utf8',
      killSignal: 'SIGKILL',
      maxBuffer: PROCESS_LIST_MAX_BUFFER,
      timeout: PROCESS_LIST_TIMEOUT_MS,
    });
    if (result.error || (result.status !== 0 && processTreeExists(child))) {
      try {
        child.kill('SIGKILL');
      } catch (cause) {
        if (cause?.code !== 'ESRCH') throw cause;
      }
    }
    if (await waitForExit(() => processTreeExists(child), confirmationMs)) {
      return;
    }
  } else {
    const targets = new Map();
    if (processTreeExists(child)) {
      const root = { pid: child.pid, groupPid: child.pid, depth: 0 };
      targets.set(child.pid, root);
    }
    let ownGroupPid;
    let terminationCause;
    // Discovery failures (a `/bin/ps` timeout under load) are transient and
    // retryable; signal failures mean we genuinely could not kill the tree.
    // Only the latter may condemn a tree that later reads as gone, so they
    // are tracked separately and never cleared by a retry.
    let discoveryCause;
    const discover = () => {
      try {
        const discovery = discoverUnixProcessTargets(child.pid, marker);
        ownGroupPid = discovery.ownGroupPid;
        for (const [pid, target] of discovery.targets) {
          targets.set(pid, target);
        }
        discoveryCause = undefined;
        return true;
      } catch (cause) {
        discoveryCause ??= cause;
        return false;
      }
    };
    // Re-reads the process table until it answers, so a transient `ps`
    // timeout cannot be mistaken for unverifiable cleanup.
    const confirmCleanup = async () => {
      const deadline = Date.now() + confirmationMs;
      for (;;) {
        if (discover()) return !targetsExist();
        if (Date.now() >= deadline) return false;
        await wait(Math.min(50, Math.max(1, deadline - Date.now())));
      }
    };
    const targetsExist = () => unixProcessTargetsExist(targets, ownGroupPid);
    discover();
    if (!targetsExist()) {
      if (!discoveryCause) return;
      if (await confirmCleanup()) return;
      throw releaseError(
        'IOS_RELEASE_SUBPROCESS_TERMINATION',
        `Complete descendant cleanup could not be verified: ${
          discoveryCause instanceof Error
            ? discoveryCause.message
            : 'unknown process discovery failure'
        }`,
        discoveryCause
      );
    }
    const termErrors = signalUnixProcessTargets(targets, ownGroupPid, 'SIGTERM');
    terminationCause ??= termErrors[0];
    await waitForExit(targetsExist, graceMs);
    discover();
    if (targetsExist()) {
      const killDeadline = Date.now() + confirmationMs;
      const killErrors = signalUnixProcessTargets(
        targets, ownGroupPid, 'SIGKILL'
      );
      terminationCause ??= killErrors[0];
      await waitForExit(targetsExist, confirmationMs);
      discover();
      if (targetsExist()) {
        const finalErrors = signalUnixProcessTargets(
          targets, ownGroupPid, 'SIGKILL'
        );
        terminationCause ??= finalErrors[0];
        await waitForExit(
          targetsExist,
          Math.max(0, killDeadline - Date.now())
        );
      }
    }
    // A signal failure is never retryable: if we could not deliver the kill,
    // the tree stays suspect even if the process table later reads clean.
    if (!targetsExist() && !terminationCause) {
      if (!discoveryCause) return;
      if (await confirmCleanup()) return;
    }
    releaseChildHandles(child);
    const message = targetsExist()
      ? 'A subprocess tree remained alive after forced termination.'
      : 'Subprocesses exited, but complete descendant cleanup could not be verified.';
    throw releaseError(
      'IOS_RELEASE_SUBPROCESS_TERMINATION',
      message,
      terminationCause ?? discoveryCause
    );
  }
  releaseChildHandles(child);
  throw releaseError(
    'IOS_RELEASE_SUBPROCESS_TERMINATION',
    'A subprocess tree remained alive after forced termination.'
  );
}
