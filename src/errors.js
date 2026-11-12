// Stable failure codes. Products branch on `code`, never on native message text.

/** @typedef {'STORAGE_READ_FAILED' | 'STORAGE_WRITE_FAILED' | 'STORAGE_REMOVE_FAILED' | 'MUTATION_INVALID_RESULT' | 'MUTATION_ABORTED' | 'VALIDATION_FAILED' | 'INVALID_ARGUMENT'} MnemoErrorCode */

export const codes = Object.freeze({
  STORAGE_READ_FAILED: 'STORAGE_READ_FAILED',
  STORAGE_WRITE_FAILED: 'STORAGE_WRITE_FAILED',
  STORAGE_REMOVE_FAILED: 'STORAGE_REMOVE_FAILED',
  MUTATION_INVALID_RESULT: 'MUTATION_INVALID_RESULT',
  MUTATION_ABORTED: 'MUTATION_ABORTED',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
});

export class MnemoError extends Error {
  /**
   * @param {MnemoErrorCode} code
   * @param {string} message
   * @param {{ cause?: unknown }} [options]
   */
  constructor(code, message, options) {
    super(message, options && Object.hasOwn(options, 'cause') ? { cause: options.cause } : undefined);
    this.name = 'MnemoError';
    /** @type {MnemoErrorCode} */
    this.code = code;
  }
}

/**
 * @param {unknown} error
 * @param {MnemoErrorCode} [code]
 * @returns {boolean}
 */
export function isMnemoError(error, code) {
  return error instanceof MnemoError && (code === undefined || error.code === code);
}
