# mnemo-persist

[![npm](https://badgen.net/npm/v/mnemo-persist)](https://www.npmjs.com/package/mnemo-persist)
[![downloads](https://badgen.net/npm/dm/mnemo-persist)](https://www.npmjs.com/package/mnemo-persist)
[![bundle size](https://deno.bundlejs.com/?q=mnemo-persist&badge)](https://bundlejs.com/?q=mnemo-persist)
[![license: source-available](https://badgen.net/static/license/source-available/blue)](https://github.com/iWhatty/mnemo-persist/blob/main/LICENSE)
[![stars](https://badgen.net/github/stars/iWhatty/mnemo-persist)](https://github.com/iWhatty/mnemo-persist)
[![types](https://badgen.net/npm/types/mnemo-persist)](https://www.npmjs.com/package/mnemo-persist)

Persist state from memory to disk through the browser, safely: no lost
updates, no false "saved", and failed reads that never look like empty ones.

- Per-key write queue: read, reduce and write run as one step per key.
- Multi-key critical sections with no deadlocks.
- Reads that say `ok`, `absent` or `error`, with optional validation.
- Extension storage adapter for Chrome, Firefox and Safari, Promise or
  callback style, with `runtime.lastError` read correctly.
- A test kit that can hold a write pending, fail it, or inject `lastError`.
- Zero runtime dependencies. ESM. Types included.

Pairs with [hermes-handler](https://www.npmjs.com/package/hermes-handler):
Hermes carries the intent to the owner, Mnemo keeps it.

## Install

```sh
pnpm add mnemo-persist
```

## The one-owner rule (read this first)

The write queue lives in memory. It protects writers that share **one
instance**, created in the context that owns those keys (usually the
extension's background worker). It does **not** protect a key that several
tabs, popups or devices each write on their own.

For keys with no single owner, use one key per entry and absolute writes
instead (for example `stats:<origin>`), so no writer ever reads and rewrites
another writer's data.

## Quick start

```js
import { createMutations, read } from 'mnemo-persist';
import { createStorageArea } from 'mnemo-persist/webext';

// In the background owner. Pick the area and API style explicitly.
const local = createStorageArea({ area: chrome.storage.local });
const mutations = createMutations(local);

// Every writer of 'settings' goes through this instance.
const saved = await mutations.mutate('settings', current => {
  const next = { ...current, fontSize: 14 };
  return { value: next, result: next };
});
```

Callback-style APIs (older Chrome or Safari paths) pass how to read
`lastError`; it is read inside the callback:

```js
const local = createStorageArea({
  area: chrome.storage.local,
  mode: 'callback',
  getLastError: () => chrome.runtime.lastError,
});
```

## Mutations

`mutate(key, reduce, { signal }?)` waits for earlier work on `key`, reads the
current persisted value, calls `reduce(current)`, commits, then resolves with
`result`. The reducer returns one of:

| Return | Effect |
| --- | --- |
| `{ value, result }` | Write `value` |
| `{ remove: true, result }` | Remove the key |
| `{ result }` | No write (for example, nothing to change) |

A failed write rejects the call and does not block later work. Keep reducers
short: do slow work such as hashing or network calls before calling
`mutate`. An aborted `signal` rejects with `MUTATION_ABORTED` and writes
nothing, as long as it fires before the commit starts.

`mutateKeys(keys, reduce, { signal }?)` is one critical section over several
keys. The reducer receives the present values of those keys and returns
`{ values?, remove?, result }`, touching only the declared keys. It shares
queues with `mutate`, takes every key at once, and cannot deadlock.
It copies the top-level entries of `values` and the removal list before
writing. Keep nested objects unchanged until the mutation settles.

If a reducer requests a removal and the storage area lacks `remove()`,
the mutation rejects with `INVALID_ARGUMENT` before writing any values.
This also applies to areas wrapped by `createStorageArea`. With removal
support, the write and removal still use two native calls. If the second
call fails or the browser stops between them, the write can persist.

## Reads

```js
const result = await read(local, 'policy', { validate: policySchema });
if (result.status === 'ok') use(result.value);
else if (result.status === 'absent') useDefaults();
else enterReadOnlyMode(result.error); // fail closed
```

`validate` is a plain function that returns the value or throws, or any
[Standard Schema](https://standardschema.dev) validator (zod, valibot and
others). A validation failure is an `error` with code `VALIDATION_FAILED`,
never a silent default. A stored `null`, `0`, `false` or `''` is a value.

## Watching changes

```js
import { watch } from 'mnemo-persist/webext';

const stop = watch({
  event: chrome.storage.onChanged,
  areaName: 'local',
  keys: ['settings'],
  listener: keys => refresh(keys), // re-read through your own projection
});
```

`watch` reports which keys changed and drops notices whose value did not
change (Firefox can send these). It is never a write acknowledgement; await
the mutation for that. Unsubscribe with the returned function or an
`AbortSignal`.

## Errors

Rejections are `MnemoError` instances with a stable `code`:
`STORAGE_READ_FAILED`, `STORAGE_WRITE_FAILED`, `STORAGE_REMOVE_FAILED`,
`MUTATION_INVALID_RESULT`, `MUTATION_ABORTED`, `VALIDATION_FAILED`,
`INVALID_ARGUMENT`. Check with `isMnemoError(error, codes.X)`.

Native error text is included in the message by default. Pass
`sanitizeError` to `createStorageArea` to keep it out and choose what is kept
as `cause`.

Nothing is retried, throttled or debounced: a call resolves only after the
browser finished it, and a failure always reaches the caller.

## Testing

```js
import { createFakeStorageArea } from 'mnemo-persist/testing';

const fake = createFakeStorageArea({ mode: 'callback', initial: { items: [] } });
const area = createStorageArea({ area: fake.area, mode: fake.mode, getLastError: fake.getLastError });
const mutations = createMutations(area);

const held = fake.hold('set');          // hold the next write
const first = mutations.mutate('items', c => ({ value: [...c, 'a'] }));
await held.reached;                     // it is pending now
const second = mutations.mutate('items', c => ({ value: [...c, 'b'] }));
held.release();                         // or held.fail(new Error('quota'))
await Promise.all([first, second]);
```

The fake also offers `failNext(method, error, { via })` with `lastError`,
`reject` or `throw`, `calls`, `snapshot()` and a working `onChanged`. Two
`createMutations` instances over one fake model two separate contexts.

## Not included

Schemas, defaults, quotas, migrations, encryption and cross-device conflict
resolution stay in your product. A recipe for migrations: store a version
number, upgrade on read in memory, write the upgrade back only when a user
change commits, and treat a version newer than your code as an error.

## License

Source-available under the WATT3D Source License (AGPL-3.0 with Additional Terms).
See [LICENSE](https://github.com/iWhatty/mnemo-persist/blob/main/LICENSE) and
[ADDITIONAL_TERMS.md](https://github.com/iWhatty/mnemo-persist/blob/main/ADDITIONAL_TERMS.md)
for the full terms.
