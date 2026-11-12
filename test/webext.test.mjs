import assert from 'node:assert/strict';
import test from 'node:test';
import { createMutations, codes, isMnemoError } from 'mnemo-persist';
import { createStorageArea, watch } from 'mnemo-persist/webext';

// Ported from js-build-tools web-ext-runtime.

test('Promise storage preserves the wrapped read shape and propagates write errors', async () => {
  const adapter = createStorageArea({ area: {
    async get(key) { return { [key]: { enabled: true } }; },
    async set() { throw new Error('quota denied'); },
  } });
  assert.deepEqual(await adapter.get('settings'), { settings: { enabled: true } });
  await assert.rejects(adapter.set({ settings: {} }), error => isMnemoError(error, codes.STORAGE_WRITE_FAILED) && /quota denied/.test(error.message));
});

test('callback errors are consumed during callback lifetime; failures never acknowledge success', async () => {
  let lastError;
  const adapter = createStorageArea({ mode: 'callback', getLastError: () => lastError, area: {
    get(keys, done) { lastError = { message: 'read denied' }; done(); lastError = null; },
    set(items, done) { lastError = { message: 'write denied' }; done(); lastError = null; },
    remove(keys, done) { lastError = { message: 'remove denied' }; done(); lastError = null; },
  } });
  await assert.rejects(adapter.get('settings'), error => isMnemoError(error, codes.STORAGE_READ_FAILED) && /read denied/.test(error.message));
  await assert.rejects(adapter.set({ settings: {} }), error => isMnemoError(error, codes.STORAGE_WRITE_FAILED) && /write denied/.test(error.message));
  await assert.rejects(adapter.remove('settings'), error => isMnemoError(error, codes.STORAGE_REMOVE_FAILED) && /remove denied/.test(error.message));
});

test('callback and Promise modes feed the same mutation contract', async () => {
  for (const mode of ['callback', 'promise']) {
    const values = {};
    const area = mode === 'callback' ? {
      get(key, done) { queueMicrotask(() => done({ [key]: structuredClone(values[key]) })); },
      set(update, done) { queueMicrotask(() => { Object.assign(values, structuredClone(update)); done(); }); },
    } : {
      async get(key) { return { [key]: structuredClone(values[key]) }; },
      async set(update) { Object.assign(values, structuredClone(update)); },
    };
    const mutations = createMutations(createStorageArea({ area, mode }));
    await Promise.all(['a', 'b'].map(field => mutations.mutate('settings', current => ({ value: { ...current, [field]: true }, result: field }))));
    assert.deepEqual(values.settings, { a: true, b: true });
  }
});

test('synchronous API exceptions reject and unknown API modes fail visibly', async () => {
  for (const mode of ['promise', 'callback']) {
    const area = { get() { throw new Error('unavailable'); }, set() { throw new Error('unavailable'); } };
    const adapter = createStorageArea({ area, mode });
    await assert.rejects(adapter.get('settings'), /unavailable/);
    await assert.rejects(adapter.set({ settings: {} }), /unavailable/);
  }
  assert.throws(() => createStorageArea({ area: { get() {}, set() {} }, mode: 'guess' }), /API mode/);
});

test('callback error-getter exceptions reject the operation', async () => {
  const adapter = createStorageArea({ mode: 'callback', getLastError() { throw new Error('context unavailable'); }, area: {
    get(key, done) { queueMicrotask(() => done({})); }, set(items, done) { queueMicrotask(done); },
  } });
  await assert.rejects(adapter.get('settings'), /context unavailable/);
  await assert.rejects(adapter.set({ settings: {} }), /context unavailable/);
});

test('a mismatched Promise mode fails visibly without retrying a write', async () => {
  let calls = 0;
  const adapter = createStorageArea({ area: { get() {}, set() { calls += 1; } } });
  await assert.rejects(adapter.get('settings'), /did not return a Promise/);
  await assert.rejects(adapter.set({ settings: {} }), /did not return a Promise/);
  assert.equal(calls, 1);
});

// New in mnemo-persist.

test('a missing storage area fails at construction instead of acknowledging writes', () => {
  assert.throws(() => createStorageArea({ area: undefined }), TypeError);
  assert.throws(() => createStorageArea({ area: { get() {} } }), TypeError);
});

test('remove resolves only after the native call and rejects when unsupported', async () => {
  const removed = [];
  const adapter = createStorageArea({ area: { async get() { return {}; }, async set() {}, async remove(keys) { removed.push(keys); } } });
  await adapter.remove(['a', 'b']);
  assert.deepEqual(removed, [['a', 'b']]);
  const noRemove = createStorageArea({ area: { async get() { return {}; }, async set() {} } });
  await assert.rejects(noRemove.remove('a'), error => isMnemoError(error, codes.INVALID_ARGUMENT));
});

test('sanitizeError keeps native text out of the message and replaces the cause', async () => {
  const adapter = createStorageArea({
    area: { async get() { throw new Error('secret path C:/profile'); }, async set() {} },
    sanitizeError: () => ({ code: 'storage-unavailable' }),
  });
  await assert.rejects(adapter.get('k'), error => {
    assert.equal(error.code, codes.STORAGE_READ_FAILED);
    assert.doesNotMatch(error.message, /secret/);
    assert.deepEqual(error.cause, { code: 'storage-unavailable' });
    return true;
  });
});

test('get normalizes an empty native result to an object', async () => {
  const adapter = createStorageArea({ area: { async get() { return undefined; }, async set() {} } });
  assert.deepEqual(await adapter.get('k'), {});
});

// watch

function fakeEvent() {
  const listeners = new Set();
  return {
    addListener: fn => listeners.add(fn),
    removeListener: fn => listeners.delete(fn),
    emit: (changes, area) => { for (const fn of [...listeners]) fn(changes, area); },
    get size() { return listeners.size; },
  };
}

test('watch reports changed keys, drops no-op changes and filters by key and area', () => {
  const event = fakeEvent();
  const seen = [];
  watch({ event, keys: ['a', 'b', 'gone'], areaName: 'local', listener: keys => seen.push(keys) });
  event.emit({ a: { oldValue: { x: 1 }, newValue: { x: 1 } }, b: { oldValue: 1, newValue: 2 }, other: { newValue: 1 } }, 'local');
  event.emit({ b: { oldValue: 2, newValue: 3 } }, 'sync');
  event.emit({ gone: { oldValue: 1 } }, 'local');
  event.emit({ a: { oldValue: [1], newValue: [1] } }, 'local');
  assert.deepEqual(seen, [['b'], ['gone']]);
});

test('watch works with area.onChanged, which passes no area name', () => {
  const event = fakeEvent();
  const seen = [];
  watch({ event, areaName: 'local', listener: keys => seen.push(keys) });
  event.emit({ a: { newValue: 1 } });
  assert.deepEqual(seen, [['a']]);
});

test('watch unsubscribes through the returned function or an AbortSignal', () => {
  const event = fakeEvent();
  const unsubscribe = watch({ event, listener: () => {} });
  assert.equal(event.size, 1);
  unsubscribe();
  unsubscribe();
  assert.equal(event.size, 0);
  const controller = new AbortController();
  watch({ event, listener: () => {}, signal: controller.signal });
  assert.equal(event.size, 1);
  controller.abort();
  assert.equal(event.size, 0);
  watch({ event, listener: () => {}, signal: controller.signal });
  assert.equal(event.size, 0, 'an already-aborted signal never subscribes');
});
