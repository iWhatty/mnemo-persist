// Minimal in-test area so core tests do not depend on the testing subpath.
export function memoryArea(initial = {}) {
  const values = structuredClone(initial);
  const area = {
    values,
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const key of list) if (Object.hasOwn(values, key)) out[key] = structuredClone(values[key]);
      return out;
    },
    async set(items) { Object.assign(values, structuredClone(items)); },
    async remove(keys) { for (const key of Array.isArray(keys) ? keys : [keys]) delete values[key]; },
  };
  return area;
}

// A gate that a test opens explicitly; `entered` resolves when code reaches it.
export function gate() {
  let open;
  let enter;
  const entered = new Promise(resolve => { enter = resolve; });
  const opened = new Promise(resolve => { open = resolve; });
  return { entered, open: () => open(), wait: async () => { enter(); await opened; } };
}
