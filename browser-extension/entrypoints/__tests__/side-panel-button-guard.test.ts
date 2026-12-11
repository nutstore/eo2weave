import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createContext, runInContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

// #487 gap 2: main() used to return at the CreatorWeave-page guard BEFORE
// registerSidePanelLaunch(), so `a[data-creatorweave-open]` links were dead on
// CreatorWeave origins — the capture listener was never installed there. This
// regression test executes the ACTUAL main() body (transpiled from the entry
// source, same slice-transpile approach as background-codex-status.test.ts)
// and pins that the launch listener is registered on every origin, including
// CreatorWeave pages where the floating button stays suppressed.
const entry = readFileSync(
  fileURLToPath(new URL('../side-panel-button.content.ts', import.meta.url)),
  'utf8',
)

const mainStart = entry.indexOf('main() {')
if (mainStart < 0) {
  throw new Error('main() not found in side-panel-button.content.ts')
}
const bodyOpen = entry.indexOf('{', mainStart) + 1
// main() closes with `},` right before the entry's final `})`.
const bodyClose = entry.indexOf('},\n})', mainStart)
if (bodyClose < 0) {
  throw new Error('main() closing marker not found in side-panel-button.content.ts')
}
const mainBody = entry.slice(bodyOpen, bodyClose)

const source = ts.transpileModule(`
  async (sandbox) => {
    const { document, window, isCwWebappOrigin, registerSidePanelLaunch, MutationObserver, console } = sandbox;
    ${mainBody}
  };
`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText

const CW_ORIGIN = 'https://weave.eo2suite.com'

async function runMain(options: {
  origin: string
  datasetCreatorweave?: string
}): Promise<ReturnType<typeof vi.fn>> {
  const registerSidePanelLaunch = vi.fn(() => () => {})
  const documentStub = {
    documentElement: {
      dataset: { creatorweave: options.datasetCreatorweave },
    },
    getElementById: () => null,
    body: null, // suppresses the floating button injection (tryInject retries)
  }
  const windowStub = {
    location: {
      origin: options.origin,
      href: `${options.origin}/current`,
      hostname: new URL(options.origin).hostname,
    },
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
  }

  const fn = runInContext(source, createContext({ Promise, setTimeout })) as (
    sandbox: Record<string, unknown>,
  ) => Promise<void>
  await fn({
    document: documentStub,
    window: windowStub,
    isCwWebappOrigin: (origin: string) => origin === CW_ORIGIN,
    registerSidePanelLaunch,
    MutationObserver: class {
      observe() {}
    },
    console: { log: () => {} },
  })
  return registerSidePanelLaunch
}

describe('side-panel-button content script launch registration (#487)', () => {
  it('registers the launch listener on a CreatorWeave origin (button still skipped)', async () => {
    const registerSidePanelLaunch = await runMain({ origin: CW_ORIGIN })
    expect(registerSidePanelLaunch).toHaveBeenCalledTimes(1)
  })

  it('registers the launch listener when the DOM marks the page as CreatorWeave', async () => {
    const registerSidePanelLaunch = await runMain({
      origin: 'https://example.com',
      datasetCreatorweave: 'true',
    })
    expect(registerSidePanelLaunch).toHaveBeenCalledTimes(1)
  })

  it('still registers the launch listener on non-CreatorWeave origins', async () => {
    const registerSidePanelLaunch = await runMain({ origin: 'https://example.com' })
    expect(registerSidePanelLaunch).toHaveBeenCalledTimes(1)
  })
})
