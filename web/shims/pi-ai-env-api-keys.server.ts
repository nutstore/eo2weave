/**
 * Server-side stub for @earendil-works/pi-ai's `env-api-keys` module.
 *
 * That module eagerly runs `import("node:" + "fs" | "os" | "path")` whenever
 * `process.versions.node` exists. The specifier is a runtime expression, so
 * webpack cannot resolve it: the imports reject with MODULE_NOT_FOUND and,
 * because the library attaches no `.catch`, every prerendered page logs three
 * unhandled rejections (`Cannot find module 'node:fs'`, …).
 *
 * Provider API-key lookup only matters in the browser — that is where the app
 * actually talks to LLM providers. The server bundle exists only to prerender
 * static HTML, so next.config.mjs swaps this module in for server builds only
 * and the browser bundle keeps the real implementation.
 */

export function findEnvKeys(_provider?: string): string[] | undefined {
  return undefined
}

export function getEnvApiKey(_provider?: string): string | undefined {
  return undefined
}
