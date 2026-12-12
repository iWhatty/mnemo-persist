import { MnemoError, codes } from './errors.js';

// The webext adapter always exposes a callable remove(), including when it
// can only reject. Share its capability across separately bundled entries.
const supportsRemove = Symbol.for('mnemo-persist.supportsRemove');

function availableRemove(area) {
  const remove = area.remove;
  return typeof remove === 'function' && remove[supportsRemove] !== false ? remove : null;
}

export function forwardRemoveSupport(method, area) {
  Object.defineProperty(method, supportsRemove, { get: () => availableRemove(area) !== null });
}

export function requireRemove(area) {
  const remove = availableRemove(area);
  if (!remove) {
    throw new MnemoError(codes.INVALID_ARGUMENT, 'This storage area has no remove()');
  }
  return remove;
}
