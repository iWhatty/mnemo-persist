// A read that cannot be mistaken for "absent" when it failed. Products choose
// their fail-closed behaviour from `status`; this module never supplies defaults.

import { MnemoError, codes } from './errors.js';

/**
 * Standard Schema v1 shape (https://standardschema.dev), declared structurally so
 * zod, valibot or any compatible validator plugs in without a dependency.
 * @typedef {{ '~standard': { validate: (value: unknown) => StandardResult | Promise<StandardResult> } }} StandardSchema
 * @typedef {{ value: unknown, issues?: undefined } | { issues: ReadonlyArray<{ message: string }> }} StandardResult
 */

/**
 * @template [T=unknown]
 * @typedef {{ status: 'ok', value: T } | { status: 'absent' } | { status: 'error', error: Error }} ReadResult
 */

/**
 * @template [T=unknown]
 * @param {{ get: (keys: string) => Promise<Record<string, unknown>> }} storageArea
 * @param {string} key
 * @param {{ validate?: StandardSchema | ((value: unknown) => T | Promise<T>) }} [options]
 * @returns {Promise<ReadResult<T>>}
 */
export async function read(storageArea, key, options = {}) {
  if (typeof key !== 'string' || !key) {
    return { status: 'error', error: new MnemoError(codes.INVALID_ARGUMENT, 'A storage key is required') };
  }
  let stored;
  try {
    stored = await storageArea.get(key);
  } catch (error) {
    return { status: 'error', error: asError(error) };
  }
  if (!stored || !Object.hasOwn(stored, key) || stored[key] === undefined) return { status: 'absent' };
  const { validate } = options;
  if (!validate) return { status: 'ok', value: /** @type {T} */ (stored[key]) };
  try {
    return { status: 'ok', value: await runValidator(validate, stored[key]) };
  } catch (error) {
    return { status: 'error', error: new MnemoError(codes.VALIDATION_FAILED, `Stored value for "${key}" failed validation`, { cause: error }) };
  }
}

async function runValidator(validate, value) {
  if (typeof validate === 'function') return validate(value);
  const standard = validate?.['~standard'];
  if (!standard || typeof standard.validate !== 'function') throw new TypeError('validate must be a function or a Standard Schema');
  const outcome = await standard.validate(value);
  if (outcome.issues) throw new Error(outcome.issues.map(issue => issue.message).join('; ') || 'Invalid value');
  return outcome.value;
}

function asError(error) {
  return error instanceof Error ? error : new MnemoError(codes.STORAGE_READ_FAILED, 'Storage read failed', { cause: error });
}
