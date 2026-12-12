# Changelog

## 0.1.1 - 2026-12-12

- `mutateKeys` now rejects unsupported removals before writing any keys.
- Editing a reducer's write map or removal list during a pending write can no longer overwrite or delete unrelated keys.

## 0.1.0 - 2026-11-12

First release.

- `createMutations` with `mutate` and `mutateKeys`: per-key write queue, explicit remove, abort before commit.
- `read`: `ok` / `absent` / `error` results with optional validation, including Standard Schema validators.
- `mnemo-persist/webext`: extension storage adapter (Promise or callback with `lastError`), `remove`, and `watch`.
- `mnemo-persist/testing`: fake storage area that can hold, fail and observe calls.
- Errors carry stable `code` values.
