/**
 * Server-side stub for @sqlite.org/sqlite-wasm in the Next server build.
 *
 * The package's `node` export condition resolves to dist/node.mjs, which at
 * module scope calls `createRequire(import.meta.url)('node:fs' | 'node:os' |
 * 'node:path')`. Inside the webpack server bundle that require is resolved
 * against the emitted chunk path, so merely evaluating the module logs
 * `Cannot find module 'node:fs'` (and the same for os/path) while Next
 * prerenders static pages.
 *
 * The app only ever runs SQLite in the browser (dedicated worker + OPFS VFS),
 * so the server bundle gets this stub instead. next.config.mjs rewrites the
 * request for server bundles only; the client bundle keeps the real package.
 */

export default function sqlite3InitModule(): Promise<never> {
  return Promise.reject(
    new Error('[sqlite-wasm] SQLite is only available in the browser bundle')
  )
}
