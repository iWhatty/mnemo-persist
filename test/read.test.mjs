import assert from 'node:assert/strict';
import test from 'node:test';
import { read, codes, isMnemoError } from 'mnemo-persist';
import { memoryArea } from './helpers.mjs';

test('read distinguishes ok, absent and error', async () => {
  const area = memoryArea({ level: 0, flag: false, empty: '' });
  assert.deepEqual(await read(area, 'level'), { status: 'ok', value: 0 });
  assert.deepEqual(await read(area, 'flag'), { status: 'ok', value: false });
  assert.deepEqual(await read(area, 'empty'), { status: 'ok', value: '' });
  assert.deepEqual(await read(area, 'missing'), { status: 'absent' });
  const failing = { async get() { throw new Error('disk I/O'); } };
  const result = await read(failing, 'level');
  assert.equal(result.status, 'error');
  assert.match(result.error.message, /disk I\/O/);
});

test('a failed read is never reported as absent, even for non-Error rejections', async () => {
  const result = await read({ get: () => Promise.reject('nope') }, 'k');
  assert.equal(result.status, 'error');
  assert.ok(isMnemoError(result.error, codes.STORAGE_READ_FAILED));
});

test('a stored null is a value, not absence', async () => {
  assert.deepEqual(await read(memoryArea({ k: null }), 'k'), { status: 'ok', value: null });
});

test('a plain validator can normalize or reject; rejection is an error, never a default', async () => {
  const area = memoryArea({ level: 2, bad: 'high' });
  const level = value => { if (!Number.isInteger(value)) throw new Error('not a level'); return Math.min(value, 1); };
  assert.deepEqual(await read(area, 'level', { validate: level }), { status: 'ok', value: 1 });
  const bad = await read(area, 'bad', { validate: level });
  assert.equal(bad.status, 'error');
  assert.ok(isMnemoError(bad.error, codes.VALIDATION_FAILED));
  assert.match(bad.error.cause.message, /not a level/);
});

test('Standard Schema validators plug in without a dependency', async () => {
  const schema = { '~standard': { version: 1, vendor: 'test', validate: value => typeof value === 'number' ? { value: value * 2 } : { issues: [{ message: 'expected number' }] } } };
  const asyncSchema = { '~standard': { version: 1, vendor: 'test', validate: async value => ({ value }) } };
  const area = memoryArea({ n: 2, s: 'x' });
  assert.deepEqual(await read(area, 'n', { validate: schema }), { status: 'ok', value: 4 });
  assert.deepEqual(await read(area, 'n', { validate: asyncSchema }), { status: 'ok', value: 2 });
  const bad = await read(area, 's', { validate: schema });
  assert.equal(bad.status, 'error');
  assert.match(bad.error.cause.message, /expected number/);
});

test('an invalid key is an error result, not a throw', async () => {
  const result = await read(memoryArea(), '');
  assert.equal(result.status, 'error');
  assert.ok(isMnemoError(result.error, codes.INVALID_ARGUMENT));
});
