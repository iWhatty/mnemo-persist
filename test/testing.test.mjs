import assert from 'node:assert/strict';
import test from 'node:test';
import { createMutations, read, codes, isMnemoError } from 'mnemo-persist';
import { createStorageArea, watch } from 'mnemo-persist/webext';
import { createFakeStorageArea } from 'mnemo-persist/testing';

function wire(fake) {
  return createStorageArea({ area: fake.area, mode: fake.mode, getLastError: fake.getLastError });
}

for (const mode of ['promise', 'callback']) {
  test(`fake (${mode}): get shapes match the extension API`, async () => {
    const fake = createFakeStorageArea({ mode, initial: { a: 1, b: { c: 2 } } });
    const area = wire(fake);
    assert.deepEqual(await area.get('a'), { a: 1 });
    assert.deepEqual(await area.get(['a', 'missing']), { a: 1 });
    assert.deepEqual(await area.get(null), { a: 1, b: { c: 2 } });
    assert.deepEqual(await area.get({ a: 0, z: 'fallback' }), { a: 1, z: 'fallback' });
    const copy = await area.get('b');
    copy.b.c = 99;
    assert.deepEqual(fake.snapshot().b, { c: 2 }, 'values are cloned, not shared');
  });

  test(`fake (${mode}): held set keeps the next read waiting; release in either order preserves both`, async () => {
    for (const releaseFirst of [true, false]) {
      const fake = createFakeStorageArea({ mode, initial: { settings: {} } });
      const mutations = createMutations(wire(fake));
      const held = fake.hold('set');
      const first = mutations.mutate('settings', current => ({ value: { ...current, a: true } }));
      await held.reached;
      const second = mutations.mutate('settings', current => ({ value: { ...current, b: true } }));
      await new Promise(resolve => setTimeout(resolve, 5));
      assert.equal(fake.calls.filter(call => call.method === 'get').length, 1, 'second read waits for acknowledgement');
      if (releaseFirst) held.release();
      else setTimeout(() => held.release(), 5);
      await Promise.all([first, second]);
      assert.deepEqual(fake.snapshot().settings, { a: true, b: true });
    }
  });

  test(`fake (${mode}): a held call can be failed; no false acknowledgement, queue recovers`, async () => {
    const fake = createFakeStorageArea({ mode, initial: { items: [] } });
    const mutations = createMutations(wire(fake));
    const held = fake.hold('set');
    const first = mutations.mutate('items', current => ({ value: [...current, 'lost'] }));
    await held.reached;
    held.fail(new Error('quota exceeded'));
    await assert.rejects(first, error => isMnemoError(error, codes.STORAGE_WRITE_FAILED) && /quota exceeded/.test(error.message));
    assert.equal(await mutations.mutate('items', current => ({ value: [...current, 'kept'], result: true })), true);
    assert.deepEqual(fake.snapshot().items, ['kept']);
  });

  test(`fake (${mode}): failNext injects read, write and remove failures`, async () => {
    const fake = createFakeStorageArea({ mode, initial: { k: 1 } });
    const area = wire(fake);
    fake.failNext('get', new Error('read gone'));
    const result = await read(area, 'k');
    assert.equal(result.status, 'error');
    assert.ok(isMnemoError(result.error, codes.STORAGE_READ_FAILED));
    fake.failNext('remove');
    await assert.rejects(area.remove('k'), error => isMnemoError(error, codes.STORAGE_REMOVE_FAILED));
    assert.deepEqual(fake.snapshot(), { k: 1 });
    fake.failNext('set', new Error('sync boom'), { via: 'throw' });
    await assert.rejects(area.set({ k: 2 }), /sync boom/);
    assert.deepEqual(fake.snapshot(), { k: 1 });
    await area.set({ k: 3 });
    assert.deepEqual(fake.snapshot(), { k: 3 });
  });
}

test('fake callback lastError is visible only while the callback runs', async () => {
  const fake = createFakeStorageArea({ mode: 'callback' });
  fake.failNext('set', new Error('denied'));
  let during;
  await new Promise(resolve => fake.area.set({ k: 1 }, () => { during = fake.getLastError(); resolve(); }));
  assert.deepEqual(during, { message: 'denied' });
  assert.equal(fake.getLastError(), null);
});

test('fake onChanged feeds watch, including Firefox-style unchanged notices', async () => {
  const fake = createFakeStorageArea({ initial: { a: 1 } });
  const area = wire(fake);
  const seen = [];
  watch({ event: fake.area.onChanged, listener: keys => seen.push(keys) });
  await area.set({ a: 1 });
  await area.set({ a: 2, b: 1 });
  await area.remove(['b', 'never']);
  assert.deepEqual(seen, [['a', 'b'], ['b']]);
});

test('separate owners over one fake model separate contexts: the queue does not cross them', async () => {
  // Documents the one-owner rule: two instances lose an update under overlap.
  const fake = createFakeStorageArea({ initial: { map: {} } });
  const tabA = createMutations(wire(fake));
  const tabB = createMutations(wire(fake));
  const held = fake.hold('set');
  const first = tabA.mutate('map', current => ({ value: { ...current, a: 1 } }));
  await held.reached;
  await tabB.mutate('map', current => ({ value: { ...current, b: 1 } }));
  held.release();
  await first;
  assert.deepEqual(fake.snapshot().map, { a: 1 }, 'b is lost: use one owner or one key per entry');
});

for (const adapter of ['direct', 'promise', 'callback']) {
  test(`mutateKeys (${adapter}): unsupported removal prevents the entire write and releases both keys`, async () => {
    const initial = { a: 1, b: 2 };
    const fake = createFakeStorageArea({ mode: adapter === 'callback' ? 'callback' : 'promise', initial });
    const mutations = createMutations(adapter === 'direct' ? fake.area : wire(fake));
    delete fake.area.remove;
    await assert.rejects(mutations.mutateKeys(['a', 'b'], () => ({ values: { a: 3 }, remove: ['b'] })),
      error => isMnemoError(error, codes.INVALID_ARGUMENT));
    assert.deepEqual(fake.calls.map(call => call.method), ['get']);
    assert.deepEqual(fake.snapshot(), initial);
    await mutations.mutateKeys(['a', 'b'], current => ({ values: { a: current.a + 1, b: current.b + 1 }, remove: [] }));
    assert.deepEqual(fake.snapshot(), { a: 2, b: 3 });
  });
}

test('mutateKeys only writes and removes validated keys if the reducer result changes during the write', async () => {
  const fake = createFakeStorageArea({ initial: { a: 1, b: 2, c: 3 } });
  const mutations = createMutations(wire(fake));
  const held = fake.hold('set');
  const remove = ['b', 'b'];
  const values = { a: 4 };
  const pending = mutations.mutateKeys(['a', 'b'], () => ({ values, remove }));
  await held.reached;
  values.a = 5;
  values.c = 6;
  remove.push('c');
  held.release();
  await pending;
  assert.deepEqual(fake.calls.at(-1), { method: 'remove', input: ['b'] });
  assert.deepEqual(fake.snapshot(), { a: 4, c: 3 });
});

test('mutateKeys over the fake commits writes and removes; remove failure surfaces', async () => {
  const fake = createFakeStorageArea({ mode: 'callback', initial: { config: { level: 1 }, strip: true } });
  const mutations = createMutations(wire(fake));
  fake.failNext('remove', new Error('remove failed'));
  await assert.rejects(mutations.mutateKeys(['config', 'strip'], () => ({ values: { strip: false }, remove: ['config'] })),
    error => isMnemoError(error, codes.STORAGE_REMOVE_FAILED));
  assert.deepEqual(fake.snapshot(), { config: { level: 1 }, strip: false }, 'two native calls: the write landed, the remove did not');
  await mutations.mutateKeys(['config', 'strip'], () => ({ remove: ['config'] }));
  assert.deepEqual(fake.snapshot(), { strip: false });
});
