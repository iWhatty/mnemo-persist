// Compound-value mutation queue. Create one instance per storage area in the
// context that owns those keys, and route every writer through it. The queue is
// in memory: it serializes callers of this instance, not other tabs, popups or
// devices. Reducers are local functions, never code received by message.

import { MnemoError, codes } from './errors.js';
import { requireRemove } from './removal.js';

const RESOLVED = Promise.resolve();
const noop = () => {};

/**
 * @typedef {object} StorageArea
 * @property {(keys: string | string[]) => Promise<Record<string, unknown>>} get
 * @property {(items: Record<string, unknown>) => Promise<void>} set
 * @property {(keys: string | string[]) => Promise<void>} [remove]
 */

/**
 * @template [R=unknown]
 * @typedef {{ value: unknown, result?: R } | { remove: true, result?: R } | { result?: R }} Mutation
 */

/**
 * @template [R=unknown]
 * @typedef {{ values?: Record<string, unknown>, remove?: string[], result?: R }} MultiMutation
 */

/** @typedef {{ signal?: AbortSignal }} MutateOptions */

/**
 * @param {StorageArea} storageArea
 */
export function createMutations(storageArea) {
  if (!storageArea || typeof storageArea.get !== 'function' || typeof storageArea.set !== 'function') {
    throw new TypeError('A Promise storage area with get/set is required');
  }
  /** @type {Map<string, Promise<void>>} */
  const queues = new Map();

  // Registration is synchronous, so a call that names several keys takes its
  // place behind every predecessor at once; it never waits while holding a key.
  /**
   * @template T
   * @param {string[]} keys
   * @param {() => Promise<T>} run
   * @returns {Promise<T>}
   */
  function enqueue(keys, run) {
    const pending = Promise.all(keys.map(key => queues.get(key) || RESOLVED)).then(run);
    const tail = pending.then(noop, noop);
    for (const key of keys) queues.set(key, tail);
    void tail.then(() => {
      for (const key of keys) if (queues.get(key) === tail) queues.delete(key);
    });
    return pending;
  }

  return {
    /**
     * Read the key's persisted value, reduce it, commit, then resolve with `result`.
     * @template R
     * @param {string} key
     * @param {(current: unknown) => Mutation<R> | Promise<Mutation<R>>} reduce
     * @param {MutateOptions} [options]
     * @returns {Promise<R | undefined>}
     */
    mutate(key, reduce, options = {}) {
      if (typeof key !== 'string' || !key || typeof reduce !== 'function') {
        return Promise.reject(new MnemoError(codes.INVALID_ARGUMENT, 'A storage key and reducer are required'));
      }
      const { signal } = options;
      return enqueue([key], async () => {
        throwIfAborted(signal);
        const current = (await storageArea.get(key))?.[key];
        const change = await reduce(current);
        throwIfAborted(signal);
        if (!isPlainObject(change)) throw invalid('Expected a mutation result object');
        const writes = Object.hasOwn(change, 'value');
        const removes = readRemoveFlag(change);
        if (writes && removes) throw invalid('A mutation cannot both write and remove');
        if (writes) await storageArea.set({ [key]: /** @type {{ value: unknown }} */ (change).value });
        else if (removes) await requireRemove(storageArea).call(storageArea, key);
        return change.result;
      });
    },

    /**
     * One critical section over several keys. The reducer receives the present
     * values of the named keys and may write and remove only those keys.
     * Writes and removes are two native calls, not one atomic commit.
     * @template R
     * @param {string[]} keys
     * @param {(current: Record<string, unknown>) => MultiMutation<R> | Promise<MultiMutation<R>>} reduce
     * @param {MutateOptions} [options]
     * @returns {Promise<R | undefined>}
     */
    mutateKeys(keys, reduce, options = {}) {
      if (!Array.isArray(keys) || !keys.length || keys.some(key => typeof key !== 'string' || !key) || typeof reduce !== 'function') {
        return Promise.reject(new MnemoError(codes.INVALID_ARGUMENT, 'A non-empty list of storage keys and a reducer are required'));
      }
      const names = [...new Set(keys)].sort();
      const { signal } = options;
      return enqueue(names, async () => {
        throwIfAborted(signal);
        const stored = (await storageArea.get(names)) || {};
        /** @type {Record<string, unknown>} */
        const current = {};
        for (const key of names) if (Object.hasOwn(stored, key)) current[key] = stored[key];
        const change = await reduce(current);
        throwIfAborted(signal);
        if (!isPlainObject(change)) throw invalid('Expected a mutation result object');
        const values = change.values === undefined ? {} : change.values;
        const requested = change.remove === undefined ? [] : change.remove;
        if (!isPlainObject(values)) throw invalid('values must be an object');
        if (!Array.isArray(requested)) throw invalid('remove must be an array of keys');
        // Snapshot before validation so a pending set cannot change which keys we remove.
        const remove = requested.length ? [...new Set(requested)] : [];
        const declared = new Set(names);
        const written = Object.keys(values);
        for (const key of [...written, ...remove]) {
          if (!declared.has(key)) throw invalid(`Key "${key}" was not declared for this mutation`);
        }
        if (remove.some(key => Object.hasOwn(values, key))) throw invalid('A key cannot be both written and removed');
        const removeKeys = remove.length ? requireRemove(storageArea) : null;
        // A provider may read the record after the reducer's owner edits it.
        if (written.length) await storageArea.set(Object.fromEntries(written.map(key => [key, values[key]])));
        if (removeKeys) await removeKeys.call(storageArea, remove);
        return change.result;
      });
    },
  };
}

function readRemoveFlag(change) {
  if (!Object.hasOwn(change, 'remove') || change.remove === false) return false;
  if (change.remove === true) return true;
  throw invalid('remove must be true when present');
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw new MnemoError(codes.MUTATION_ABORTED, 'Mutation aborted before commit', { cause: signal.reason });
}

function invalid(message) {
  return new MnemoError(codes.MUTATION_INVALID_RESULT, message);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
