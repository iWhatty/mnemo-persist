export { createMutations } from './mutations.js';
export { read } from './read.js';
export { MnemoError, codes, isMnemoError } from './errors.js';

/**
 * @template [T=unknown]
 * @typedef {import('./read.js').ReadResult<T>} ReadResult
 */
/** @typedef {import('./read.js').StandardSchema} StandardSchema */
/** @typedef {import('./mutations.js').StorageArea} StorageArea */
/** @typedef {import('./errors.js').MnemoErrorCode} MnemoErrorCode */
