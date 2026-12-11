import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

// #487 gap 1: the background's `cw_side_panel_open` branch used to swallow a
// failed chrome.sidePanel.open() (log only). The content script prevents the
// link's default navigation up front, so without a reply the user gets NEITHER
// the side panel NOR the link destination. These tests run the ACTUAL source
// (same transpile-slice approach as background-codex-status.test.ts) and pin
// the reply contract on every launch path:
//   - the listener branch's direct open (panel already open, link re-launch)
//   - openSidePanelForTab (panel closed — the common link-launch path)
const background = readFileSync(new URL('../background.ts', import.meta.url), 'utf8')

// ── Slice 1: the cw_side_panel_toggle/open listener branch ──
const branchStart = background.indexOf("if (message.type === 'cw_side_panel_toggle'")
const branchEnd = background.indexOf('── Side panel: binding registration')
if (branchStart < 0 || branchEnd < 0) {
  throw new Error('cw_side_panel_toggle/open branch markers not found in background.ts')
}
const branch = background.slice(branchStart, branchEnd)

const branchSource = ts.transpileModule(`
  (async ({ message, sender, sendResponse, state, openSidePanelForTab }) => {
    const _sender = sender;
    const _globalPanelOpenState = state;
    const _hydration = Promise.resolve();
    const setGlobalPanelOpen = () => {};
    ${branch}
  });
`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText

// ── Slice 2: openSidePanelForTab (shared launcher with the #487 respond cb) ──
const launcherStart = background.indexOf('function openSidePanelForTab')
const launcherEnd = background.indexOf('chrome.runtime.onMessage.addListener', launcherStart)
if (launcherStart < 0 || launcherEnd < 0) {
  throw new Error('openSidePanelForTab markers not found in background.ts')
}
const launcher = background.slice(launcherStart, launcherEnd)

const launcherSource = ts.transpileModule(`
  (function (sandbox) {
    const { chrome, crypto, console, URL, URLSearchParams } = sandbox;
    const CW_WEBAPP_APP_PATH = '/app';
    const getCwWebappBaseUrl = () => 'https://weave.eo2suite.com';
    const rememberSidePanelBinding = () => {};
    const persistPanelSettleState = () => {};
    const setGlobalPanelOpen = () => {};
    let _panelSettleState = null;
    ${launcher}
    return { openSidePanelForTab };
  });
`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText

interface BranchArgs {
  message: { type: string }
  sender?: { tab?: { id: number; windowId?: number } }
  sendResponse: (response: unknown) => void
  state: { open: boolean; hydrated: boolean }
  openSidePanelForTab?: (...args: unknown[]) => void
}

function makeBranchHandle(open: ReturnType<typeof vi.fn>) {
  const context = createContext({
    Promise,
    console,
    crypto: { randomUUID: () => 'test-binding' },
    chrome: { sidePanel: { open, setOptions: () => {} } },
  })
  return runInContext(branchSource, context) as (args: BranchArgs) => Promise<boolean | undefined>
}

type OpenSidePanelForTab = (
  tabId: number,
  pageUrl: string,
  windowId?: number,
  respond?: (ok: boolean) => void,
) => void

function makeLauncher(open: ReturnType<typeof vi.fn>): OpenSidePanelForTab {
  const context = createContext({ Promise, console })
  const factory = runInContext(launcherSource, context) as (sandbox: {
    chrome: { sidePanel: { open: ReturnType<typeof vi.fn>; setOptions: () => void } }
    crypto: { randomUUID: () => string }
    console: Console
    URL: typeof URL
    URLSearchParams: typeof URLSearchParams
  }) => { openSidePanelForTab: OpenSidePanelForTab }
  return factory({
    chrome: { sidePanel: { open, setOptions: () => {} } },
    crypto: { randomUUID: () => 'test-binding' },
    console,
    URL,
    URLSearchParams: globalThis.URLSearchParams,
  }).openSidePanelForTab
}

describe('background cw_side_panel_open failure reply (#487)', () => {
  it('listener replies ok:true and keeps the channel open when the direct open resolves', async () => {
    const open = vi.fn(() => Promise.resolve())
    const handle = makeBranchHandle(open)
    const responses: unknown[] = []
    const returnValue = await handle({
      message: { type: 'cw_side_panel_open' },
      sender: { tab: { id: 42, windowId: 7 } },
      sendResponse: (response: unknown) => { responses.push(response) },
      state: { open: true, hydrated: true },
    })

    expect(open).toHaveBeenCalledWith({ windowId: 7 })
    await vi.waitFor(() => {
      expect(responses).toEqual([{ ok: true }])
    })
    // The async reply requires the channel to stay open past the listener.
    expect(returnValue).toBe(true)
  })

  it('listener replies ok:false when the direct open rejects', async () => {
    // Pre-attach a no-op catch so vitest does not flag the raw rejection as
    // unhandled; the branch attaches its own .catch().
    const rejection = Promise.reject(new Error('No matching side panel.'))
    rejection.catch(() => {})
    const open = vi.fn(() => rejection)
    const handle = makeBranchHandle(open)
    const responses: unknown[] = []
    const returnValue = await handle({
      message: { type: 'cw_side_panel_open' },
      sender: { tab: { id: 42, windowId: 7 } },
      sendResponse: (response: unknown) => { responses.push(response) },
      state: { open: true, hydrated: true },
    })

    expect(open).toHaveBeenCalledWith({ windowId: 7 })
    await vi.waitFor(() => {
      expect(responses).toEqual([{ ok: false }])
    })
    expect(returnValue).toBe(true)
  })

  it('openSidePanelForTab reports success through the respond callback', async () => {
    const open = vi.fn(() => Promise.resolve())
    const openSidePanelForTab = makeLauncher(open)
    const responses: unknown[] = []
    openSidePanelForTab(42, 'https://example.com/page', 7, ok => responses.push({ ok }))

    expect(open).toHaveBeenCalled()
    await vi.waitFor(() => {
      expect(responses).toEqual([{ ok: true }])
    })
  })

  it('openSidePanelForTab reports failure through the respond callback', async () => {
    const rejection = Promise.reject(new Error('No matching side panel.'))
    rejection.catch(() => {})
    const open = vi.fn(() => rejection)
    const openSidePanelForTab = makeLauncher(open)
    const responses: unknown[] = []
    openSidePanelForTab(42, 'https://example.com/page', 7, ok => responses.push({ ok }))

    await vi.waitFor(() => {
      expect(responses).toEqual([{ ok: false }])
    })
  })
})
