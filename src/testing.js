// Fake extension storage area for tests. It can hold the next call of a method
// pending until the test releases or fails it, inject lastError/throw/reject
// failures, and emit onChanged like the browser does.

/**
 * @typedef {'get' | 'set' | 'remove'} Method
 * @typedef {'lastError' | 'reject' | 'throw'} FailureStyle
 */

/**
 * @typedef {object} HeldCall
 * @property {Promise<unknown>} reached Resolves with the call input when the held call arrives.
 * @property {() => void} release Apply the call now.
 * @property {(error?: unknown) => void} fail Fail the call instead of applying it.
 */

/**
 * @param {{ mode?: 'promise' | 'callback', initial?: Record<string, unknown>, areaName?: string, emitUnchanged?: boolean }} [options]
 */
export function createFakeStorageArea({ mode = 'promise', initial = {}, areaName = 'local', emitUnchanged = true } = {}) {
  if (mode !== 'promise' && mode !== 'callback') throw new TypeError('Unknown storage API mode');
  const values = structuredClone(initial);
  /** @type {Array<{ method: Method, input: unknown }>} */
  const calls = [];
  const listeners = new Set();
  /** @type {Map<Method, Array<{ arrive: (input: unknown) => void, decision: Promise<{ error?: unknown }> }>>} */
  const holds = new Map();
  /** @type {Map<Method, Array<{ error: unknown, via: FailureStyle }>>} */
  const failures = new Map();
  /** @type {{ message: string } | null} */
  let lastError = null;

  function emit(changes) {
    if (!Object.keys(changes).length) return;
    for (const listener of [...listeners]) listener(structuredClone(changes), areaName);
  }

  const apply = {
    get(keys) {
      const out = {};
      if (keys === null || keys === undefined) return structuredClone(values);
      if (typeof keys === 'string') keys = [keys];
      if (Array.isArray(keys)) {
        for (const key of keys) if (Object.hasOwn(values, key)) out[key] = structuredClone(values[key]);
        return out;
      }
      for (const [key, fallback] of Object.entries(keys)) out[key] = Object.hasOwn(values, key) ? structuredClone(values[key]) : fallback;
      return out;
    },
    set(items) {
      const changes = {};
      for (const [key, value] of Object.entries(structuredClone(items))) {
        const had = Object.hasOwn(values, key);
        const old = values[key];
        values[key] = value;
        if (emitUnchanged || !had || JSON.stringify(old) !== JSON.stringify(value)) {
          changes[key] = had ? { oldValue: structuredClone(old), newValue: structuredClone(value) } : { newValue: structuredClone(value) };
        }
      }
      emit(changes);
    },
    remove(keys) {
      const changes = {};
      for (const key of typeof keys === 'string' ? [keys] : keys) {
        if (!Object.hasOwn(values, key)) continue;
        changes[key] = { oldValue: structuredClone(values[key]) };
        delete values[key];
      }
      emit(changes);
    },
  };

  function toError(error, method) {
    return error instanceof Error ? error : new Error(typeof error === 'string' ? error : `Fake storage ${method} failed`);
  }

  // Resolves { error } or { result } once any hold on this call is decided.
  async function perform(method, input, failure) {
    const held = holds.get(method)?.shift();
    let error = failure?.error;
    let failed = Boolean(failure);
    if (held) {
      held.arrive(structuredClone(input));
      const decision = await held.decision;
      if (Object.hasOwn(decision, 'error')) { error = decision.error; failed = true; }
    }
    return failed ? { error: toError(error, method) } : { result: apply[method](input) };
  }

  // Records the call and raises a queued synchronous throw, as a native API can.
  function begin(method, input) {
    calls.push({ method, input: structuredClone(input) });
    const failure = failures.get(method)?.shift();
    if (failure?.via === 'throw') throw toError(failure.error, method);
    return failure;
  }

  function nativeMethod(method) {
    if (mode === 'promise') {
      return input => {
        const failure = begin(method, input);
        return perform(method, input, failure).then(outcome => {
          if (outcome.error) throw outcome.error;
          return outcome.result;
        });
      };
    }
    // Callback APIs report every failure through runtime.lastError, set only
    // while the callback runs.
    return (input, done) => {
      const failure = begin(method, input);
      void perform(method, input, failure).then(outcome => {
        if (!outcome.error) return done?.(outcome.result);
        lastError = { message: outcome.error.message };
        try { done?.(); } finally { lastError = null; }
      });
    };
  }

  const area = {
    get: nativeMethod('get'),
    set: nativeMethod('set'),
    remove: nativeMethod('remove'),
    onChanged: {
      addListener(listener) { listeners.add(listener); },
      removeListener(listener) { listeners.delete(listener); },
      hasListener(listener) { return listeners.has(listener); },
    },
  };

  return {
    /** The native-like area to pass to createStorageArea({ area, mode, getLastError }). */
    area,
    mode,
    /** Reads the injected runtime.lastError; valid only inside a callback. */
    getLastError: () => lastError,
    /** All calls in arrival order. */
    calls,
    /** A copy of the stored values. */
    snapshot: () => structuredClone(values),
    /**
     * Hold the next call of `method` until released or failed.
     * @param {Method} method
     * @returns {HeldCall}
     */
    hold(method) {
      /** @type {(input: unknown) => void} */
      let arrive = () => {};
      /** @type {(decision: { error?: unknown }) => void} */
      let decide = () => {};
      const reached = new Promise(resolve => { arrive = resolve; });
      const decision = new Promise(resolve => { decide = resolve; });
      const list = holds.get(method) || [];
      list.push({ arrive, decision });
      holds.set(method, list);
      return { reached, release: () => decide({}), fail: (error = new Error(`Fake storage ${method} failed`)) => decide({ error }) };
    },
    /**
     * Fail the next call of `method`.
     * @param {Method} method
     * @param {unknown} [error]
     * @param {{ via?: FailureStyle }} [options] Defaults to lastError in callback mode and reject in promise mode.
     */
    failNext(method, error = new Error(`Fake storage ${method} failed`), { via } = {}) {
      const list = failures.get(method) || [];
      list.push({ error, via: via || (mode === 'callback' ? 'lastError' : 'reject') });
      failures.set(method, list);
    },
  };
}
