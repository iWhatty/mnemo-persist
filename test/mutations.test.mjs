import assert from 'node:assert/strict';
import test from 'node:test';
import { createMutations, codes, isMnemoError } from 'mnemo-persist';
import { memoryArea, gate } from './helpers.mjs';

// Ported from js-build-tools web-ext-runtime.

test('serializes compound updates from concurrent callers', async () => {
  const area = memoryArea();
  const mutations = createMutations(area);
  const results = await Promise.all(Array.from({ length: 10 }, (_, index) => mutations.mutate('items', current => {
    const next = [...(current || []), index];
    return { value: next, result: next.length };
  })));
  assert.deepEqual(area.values.items, Array.from({ length: 10 }, (_, index) => index));
  assert.deepEqual(results, Array.from({ length: 10 }, (_, index) => index + 1));
});

test('reports write failures and recovers for queued later mutations', async () => {
  const area = memoryArea();
  const set = area.set;
  let fail = true;
  area.set = async items => { if (fail) { fail = false; throw new Error('quota'); } await set(items); };
  const mutations = createMutations(area);
  const first = mutations.mutate('items', () => ({ value: ['lost'] }));
  const second = mutations.mutate('items', current => ({ value: [...(current || []), 'kept'], result: true }));
  await assert.rejects(first, /quota/);
  assert.equal(await second, true);
  assert.deepEqual(area.values.items, ['kept']);
  assert.equal(await mutations.mutate('items', () => ({ result: false })), false);
  assert.deepEqual(area.values.items, ['kept']);
});

test('blocked writes serialize only their own key', { timeout: 3000 }, async () => {
  const area = memoryArea();
  const set = area.set;
  const held = gate();
  area.set = async items => { if (Object.hasOwn(items, 'a')) await held.wait(); await set(items); };
  const mutations = createMutations(area);
  const first = mutations.mutate('a', () => ({ value: 1 }));
  await held.entered;
  try {
    await mutations.mutate('b', () => ({ value: 2 }));
    assert.equal(area.values.b, 2);
    assert.equal(area.values.a, undefined);
  } finally { held.open(); }
  await first;
  assert.equal(area.values.a, 1);
});

// Held-write overlap in both orders: the second read must wait for the first
// write's acknowledgement, and both independent effects survive.

for (const order of [['a', 'b'], ['b', 'a']]) {
  test(`held first write: second mutation waits and both fields survive (${order.join(' then ')})`, async () => {
    const area = memoryArea({ settings: {} });
    const set = area.set;
    const get = area.get;
    const held = gate();
    let holdNext = true;
    const reads = [];
    area.get = async keys => { reads.push(structuredClone(area.values.settings)); return get(keys); };
    area.set = async items => { if (holdNext) { holdNext = false; await held.wait(); } await set(items); };
    const mutations = createMutations(area);
    const first = mutations.mutate('settings', current => ({ value: { ...current, [order[0]]: true } }));
    await held.entered;
    const second = mutations.mutate('settings', current => ({ value: { ...current, [order[1]]: true } }));
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(reads.length, 1, 'second read must not start before the first write is acknowledged');
    held.open();
    await Promise.all([first, second]);
    assert.deepEqual(area.values.settings, { a: true, b: true });
  });
}

test('queue-bypass control: the same held-write scenario loses an update without the queue', async () => {
  // Proves the overlap tests above can detect a missing queue.
  const area = memoryArea({ settings: {} });
  const set = area.set;
  const held = gate();
  let holdNext = true;
  area.set = async items => { if (holdNext) { holdNext = false; await held.wait(); } await set(items); };
  const naive = async (key, reduce) => {
    const current = (await area.get(key))[key];
    const change = await reduce(current);
    await area.set({ [key]: change.value });
  };
  const first = naive('settings', current => ({ value: { ...current, a: true } }));
  await held.entered;
  await naive('settings', current => ({ value: { ...current, b: true } }));
  held.open();
  await first;
  assert.deepEqual(area.values.settings, { a: true }, 'naive read/modify/write loses b');
});

test('intentional same-field order is preserved: last submitted wins', async () => {
  const area = memoryArea();
  const mutations = createMutations(area);
  await Promise.all(['first', 'second', 'third'].map(name => mutations.mutate('mode', () => ({ value: name }))));
  assert.equal(area.values.mode, 'third');
});

// remove outcome

test('a reducer can remove its key explicitly', async () => {
  const area = memoryArea({ config: { level: 2 } });
  const mutations = createMutations(area);
  assert.equal(await mutations.mutate('config', () => ({ remove: true, result: 'gone' })), 'gone');
  assert.equal(Object.hasOwn(area.values, 'config'), false);
});

test('a reducer cannot both write and remove', async () => {
  const area = memoryArea({ config: 1 });
  const mutations = createMutations(area);
  await assert.rejects(mutations.mutate('config', () => ({ value: 2, remove: true })), error => isMnemoError(error, codes.MUTATION_INVALID_RESULT));
  assert.equal(area.values.config, 1);
});

test('invalid reducer results reject with a stable code and write nothing', async () => {
  const area = memoryArea({ config: 1 });
  const mutations = createMutations(area);
  for (const bad of [undefined, null, 3, [], 'x']) {
    await assert.rejects(mutations.mutate('config', () => bad), error => isMnemoError(error, codes.MUTATION_INVALID_RESULT));
  }
  assert.equal(area.values.config, 1);
});

test('invalid arguments reject with INVALID_ARGUMENT', async () => {
  const mutations = createMutations(memoryArea());
  await assert.rejects(mutations.mutate('', () => ({})), error => isMnemoError(error, codes.INVALID_ARGUMENT));
  await assert.rejects(mutations.mutate('k', null), error => isMnemoError(error, codes.INVALID_ARGUMENT));
  assert.throws(() => createMutations({ get() {} }), TypeError);
});

test('remove is required only when a reducer actually removes', async () => {
  const area = memoryArea({ config: 1 });
  delete area.remove;
  const mutations = createMutations(area);
  assert.equal(await mutations.mutate('config', () => ({ value: 2, result: true })), true);
  await assert.rejects(mutations.mutate('config', () => ({ remove: true })), error => isMnemoError(error, codes.INVALID_ARGUMENT));
  assert.equal(area.values.config, 2);
});

// abort

test('an aborted signal rejects before the reducer and writes nothing', async () => {
  const area = memoryArea({ config: 1 });
  const mutations = createMutations(area);
  const controller = new AbortController();
  controller.abort();
  let ran = false;
  await assert.rejects(mutations.mutate('config', () => { ran = true; return { value: 2 }; }, { signal: controller.signal }),
    error => isMnemoError(error, codes.MUTATION_ABORTED));
  assert.equal(ran, false);
  assert.equal(area.values.config, 1);
});

test('abort during the reducer prevents the commit and frees the queue', async () => {
  const area = memoryArea({ config: 1 });
  const mutations = createMutations(area);
  const controller = new AbortController();
  const pending = mutations.mutate('config', async () => {
    controller.abort();
    return { value: 2 };
  }, { signal: controller.signal });
  await assert.rejects(pending, error => isMnemoError(error, codes.MUTATION_ABORTED));
  assert.equal(area.values.config, 1);
  assert.equal(await mutations.mutate('config', current => ({ value: current + 10, result: current + 10 })), 11);
});

// mutateKeys

test('mutateKeys reads all keys together and commits changed keys in one set', async () => {
  const area = memoryArea({ a: 1, b: 2, c: 3 });
  const sets = [];
  const set = area.set;
  area.set = async items => { sets.push(Object.keys(items).sort()); await set(items); };
  const mutations = createMutations(area);
  const result = await mutations.mutateKeys(['b', 'a', 'b'], current => {
    assert.deepEqual(current, { a: 1, b: 2 });
    return { values: { a: current.a + 1, b: current.b + 1 }, result: 'ok' };
  });
  assert.equal(result, 'ok');
  assert.deepEqual(sets, [['a', 'b']]);
  assert.deepEqual(area.values, { a: 2, b: 3, c: 3 });
});

test('mutateKeys can write some keys and remove others', async () => {
  const area = memoryArea({ config: { level: 1 }, strip: true });
  const mutations = createMutations(area);
  await mutations.mutateKeys(['config', 'strip'], () => ({ values: { strip: false }, remove: ['config'] }));
  assert.deepEqual(area.values, { strip: false });
});

test('mutateKeys rejects outcomes that touch undeclared keys or overlap', async () => {
  const area = memoryArea({ a: 1, b: 2 });
  const mutations = createMutations(area);
  await assert.rejects(mutations.mutateKeys(['a'], () => ({ values: { b: 3 } })), error => isMnemoError(error, codes.MUTATION_INVALID_RESULT));
  await assert.rejects(mutations.mutateKeys(['a'], () => ({ remove: ['b'] })), error => isMnemoError(error, codes.MUTATION_INVALID_RESULT));
  await assert.rejects(mutations.mutateKeys(['a', 'b'], () => ({ values: { a: 0 }, remove: ['a'] })), error => isMnemoError(error, codes.MUTATION_INVALID_RESULT));
  await assert.rejects(mutations.mutateKeys([], () => ({})), error => isMnemoError(error, codes.INVALID_ARGUMENT));
  assert.deepEqual(area.values, { a: 1, b: 2 });
});

test('mutateKeys and mutate share per-key queues in both orders', async () => {
  for (const multiFirst of [true, false]) {
    const area = memoryArea({ a: [], b: [] });
    const set = area.set;
    const held = gate();
    let holdNext = true;
    area.set = async items => { if (holdNext) { holdNext = false; await held.wait(); } await set(items); };
    const mutations = createMutations(area);
    const multi = () => mutations.mutateKeys(['a', 'b'], current => ({ values: { a: [...current.a, 'multi'], b: [...current.b, 'multi'] } }));
    const single = () => mutations.mutate('b', current => ({ value: [...current, 'single'] }));
    const first = multiFirst ? multi() : single();
    await held.entered;
    const second = multiFirst ? single() : multi();
    held.open();
    await Promise.all([first, second]);
    const expectedB = multiFirst ? ['multi', 'single'] : ['single', 'multi'];
    assert.deepEqual(area.values.b, expectedB);
    assert.deepEqual(area.values.a, ['multi']);
  }
});

test('overlapping mutateKeys in opposite key order cannot deadlock', { timeout: 3000 }, async () => {
  const area = memoryArea({ a: 0, b: 0 });
  const mutations = createMutations(area);
  const bump = keys => mutations.mutateKeys(keys, current => ({ values: Object.fromEntries(keys.map(key => [key, current[key] + 1])) }));
  await Promise.all([bump(['a', 'b']), bump(['b', 'a']), bump(['a']), bump(['b', 'a'])]);
  assert.deepEqual(area.values, { a: 4, b: 3 });
});

test('a failed mutateKeys write does not block later work on any of its keys', async () => {
  const area = memoryArea({ a: 1, b: 1 });
  const set = area.set;
  let fail = true;
  area.set = async items => { if (fail) { fail = false; throw new Error('quota'); } await set(items); };
  const mutations = createMutations(area);
  await assert.rejects(mutations.mutateKeys(['a', 'b'], () => ({ values: { a: 9, b: 9 } })), /quota/);
  assert.equal(await mutations.mutate('a', current => ({ value: current + 1, result: current + 1 })), 2);
  assert.equal(await mutations.mutate('b', current => ({ value: current + 1, result: current + 1 })), 2);
});

test('a recreated owner reads durable state, not a previous instance cache', async () => {
  const area = memoryArea();
  await createMutations(area).mutate('items', () => ({ value: ['one'] }));
  const next = createMutations(area);
  assert.deepEqual(await next.mutate('items', current => ({ value: [...current, 'two'], result: [...current, 'two'] })), ['one', 'two']);
});
