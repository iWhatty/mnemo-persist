// Compile-only check that the published declarations describe real usage.
import { createMutations, read, codes, isMnemoError, MnemoError, type ReadResult } from 'mnemo-persist';
import { createStorageArea, watch } from 'mnemo-persist/webext';
import { createFakeStorageArea } from 'mnemo-persist/testing';

const fake = createFakeStorageArea({ mode: 'callback', initial: { level: 1 } });
const area = createStorageArea({ area: fake.area, mode: fake.mode, getLastError: fake.getLastError });
const mutations = createMutations(area);

async function demo(): Promise<void> {
  const next: number | undefined = await mutations.mutate('level', (current: unknown) => ({ value: Number(current) + 1, result: Number(current) + 1 }));
  void next;
  await mutations.mutate('level', () => ({ remove: true }));
  await mutations.mutateKeys(['a', 'b'], current => ({ values: { a: current.b }, remove: ['b'], result: true }));
  const result: ReadResult<number> = await read<number>(area, 'level', { validate: (value: unknown) => Number(value) });
  if (result.status === 'ok') result.value.toFixed();
  else if (result.status === 'error') void (isMnemoError(result.error, codes.VALIDATION_FAILED) && result.error);
  const held = fake.hold('set');
  held.release();
  const stop: () => void = watch({ event: fake.area.onChanged, listener: (keys: string[]) => void keys });
  stop();
  void new MnemoError('INVALID_ARGUMENT', 'typed');
}
void demo;
