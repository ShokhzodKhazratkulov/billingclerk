const EXTERNAL_SIGNALS = ['SIGINT', 'SIGTERM'];
const SIGNAL_PROPAGATION_FALLBACK_MS = 30_000;

const activeCleanups = new Map();
const signalListeners = new Map();
let resolveInterruption;
const interruptionReceived = new Promise((resolve) => {
  resolveInterruption = resolve;
});
let interruption;

function removeSignalListeners() {
  for (const [signal, listener] of signalListeners) {
    process.removeListener(signal, listener);
  }
  signalListeners.clear();
}

function scheduleSignalPropagation(signal) {
  let propagated = false;
  let fallback;
  const propagate = () => {
    if (propagated) return;
    propagated = true;
    clearTimeout(fallback);
    process.removeListener('beforeExit', propagate);
    try {
      process.kill(process.pid, signal);
    } catch {
      process.exitCode = signal === 'SIGINT' ? 130 : 143;
    }
  };
  process.once('beforeExit', propagate);
  fallback = setTimeout(propagate, SIGNAL_PROPAGATION_FALLBACK_MS);
  fallback.unref();
}

function handleExternalSignal(signal) {
  if (interruption) return;
  let resolveCleanup;
  const cleanup = new Promise((resolve) => {
    resolveCleanup = resolve;
  });
  interruption = { cleanup, signal };
  resolveInterruption(interruption);
  const cleanups = [...activeCleanups.values()];
  void Promise.allSettled(
    cleanups.map((runCleanup) => Promise.resolve().then(runCleanup))
  ).then(() => {
    activeCleanups.clear();
    removeSignalListeners();
    scheduleSignalPropagation(signal);
    resolveCleanup();
  });
}

function installSignalListeners() {
  if (signalListeners.size > 0) return;
  for (const signal of EXTERNAL_SIGNALS) {
    const listener = () => handleExternalSignal(signal);
    signalListeners.set(signal, listener);
    process.on(signal, listener);
  }
}

export function registerExternalSignalCleanup(runCleanup) {
  const key = Symbol('release subprocess cleanup');
  activeCleanups.set(key, runCleanup);
  installSignalListeners();
  return () => {
    activeCleanups.delete(key);
    if (activeCleanups.size === 0 && !interruption) {
      removeSignalListeners();
    }
  };
}

export function getExternalSignalInterruption() {
  return interruption;
}

export function waitForExternalSignalInterruption() {
  return interruptionReceived;
}
