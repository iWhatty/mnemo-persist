// Browser-extension storage adapter. No browser globals: the product passes the
// area (chrome.storage.local, browser.storage.session, ...) and, for callback
// APIs, how to read runtime.lastError. lastError is read while its callback runs.
// Operations are never retried through another API style.

import { MnemoError, codes } from './errors.js';
import { forwardRemoveSupport, requireRemove } from './removal.js';

/**
 * @typedef {object} NativeStorageArea
 * @property {Function} get
 * @property {Function} set
 * @property {Function} [remove]
 */

/**
 * @typedef {object} StorageAreaOptions
 * @property {NativeStorageArea} area
 * @property {'promise' | 'callback'} [mode]
 * @property {() => ({ message?: string } | null | undefined)} [getLastError]
 * @property {(error: unknown) => unknown} [sanitizeError] Replaces the native error kept as `cause`; when set, native text is left out of the message.
 */

const OPERATION_CODES = { get: codes.STORAGE_READ_FAILED, set: codes.STORAGE_WRITE_FAILED, remove: codes.STORAGE_REMOVE_FAILED };
const OPERATION_NAMES = { get: 'read', set: 'write', remove: 'remove' };

/**
 * @param {StorageAreaOptions} options
 */
export function createStorageArea({ area, mode = 'promise', getLastError = () => null, sanitizeError }) {
  if (!area || typeof area.get !== 'function' || typeof area.set !== 'function') {
    throw new TypeError('A storage area with get/set is required');
  }
  if (mode !== 'promise' && mode !== 'callback') throw new TypeError('Unknown storage API mode');

  function fail(method, error) {
    const native = error instanceof Error || (error && typeof error === 'object') ? error : undefined;
    const detail = sanitizeError ? '' : nativeMessage(native);
    return new MnemoError(OPERATION_CODES[method], `Extension storage ${OPERATION_NAMES[method]} failed${detail ? `: ${detail}` : ''}`,
      { cause: sanitizeError ? sanitizeError(error) : error });
  }

  function callbackRun(method, input) {
    return new Promise((resolve, reject) => {
      try {
        area[method](input, result => {
          try {
            const lastError = getLastError();
            if (lastError) reject(fail(method, lastError));
            else resolve(result);
          } catch (error) { reject(fail(method, error)); }
        });
      } catch (error) { reject(fail(method, error)); }
    });
  }

  async function promiseRun(method, input) {
    let pending;
    try {
      pending = area[method](input);
    } catch (error) { throw fail(method, error); }
    if (!pending || typeof pending.then !== 'function') {
      throw fail(method, new TypeError('Promise storage API did not return a Promise'));
    }
    try {
      return await pending;
    } catch (error) { throw fail(method, error); }
  }

  const run = mode === 'callback' ? callbackRun : promiseRun;
  const adapter = {
    /** @param {string | string[] | null} keys @returns {Promise<Record<string, unknown>>} */
    async get(keys) {
      return (await run('get', keys)) || {};
    },
    /** @param {Record<string, unknown>} items @returns {Promise<void>} */
    async set(items) {
      await run('set', items);
    },
    /** @param {string | string[]} keys @returns {Promise<void>} */
    async remove(keys) {
      requireRemove(area);
      await run('remove', keys);
    },
  };
  forwardRemoveSupport(adapter.remove, area);
  return adapter;
}

/**
 * @typedef {object} WatchOptions
 * @property {{ addListener: Function, removeListener: Function }} event storage.onChanged or area.onChanged
 * @property {(keys: string[]) => void} listener Receives the keys whose value changed; re-read them through your projection.
 * @property {string[]} [keys] Only report these keys.
 * @property {string} [areaName] With storage.onChanged, only report this area.
 * @property {AbortSignal} [signal] Abort to unsubscribe.
 */

/**
 * Report which keys changed. A change notice is never a write acknowledgement,
 * and its values are not adopted: changes whose old and new values are equal
 * (Firefox can report these) are dropped.
 * @param {WatchOptions} options
 * @returns {() => void} unsubscribe
 */
export function watch({ event, listener, keys, areaName, signal }) {
  if (!event || typeof event.addListener !== 'function' || typeof event.removeListener !== 'function') {
    throw new TypeError('An onChanged event is required');
  }
  if (typeof listener !== 'function') throw new TypeError('A listener is required');
  const wanted = keys ? new Set(keys) : null;
  const handler = (changes, changedArea) => {
    if (areaName && changedArea !== undefined && changedArea !== areaName) return;
    const changed = Object.keys(changes || {}).filter(key => {
      if (wanted && !wanted.has(key)) return false;
      const change = changes[key] || {};
      const hasOld = Object.hasOwn(change, 'oldValue');
      const hasNew = Object.hasOwn(change, 'newValue');
      return hasOld !== hasNew || !equal(change.oldValue, change.newValue);
    });
    if (changed.length) listener(changed);
  };
  let active = false;
  const unsubscribe = () => {
    if (!active) return;
    active = false;
    event.removeListener(handler);
    signal?.removeEventListener('abort', unsubscribe);
  };
  if (signal?.aborted) return unsubscribe;
  event.addListener(handler);
  active = true;
  signal?.addEventListener('abort', unsubscribe, { once: true });
  return unsubscribe;
}

function nativeMessage(error) {
  return error && typeof error.message === 'string' ? error.message : '';
}

// Structural equality for storage values (JSON-like data).
function equal(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every(key => Object.hasOwn(b, key) && equal(a[key], b[key]));
}
