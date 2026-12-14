import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

// `eo2weave_floating_btn` has to be reported by the web app, but the click
// happens in a content script on a third-party page. The extension therefore
// RECORDS the click (openSidePanelForTab) and the panel's web app PULLS it on
// boot (cw_side_panel_take_floating_click). These tests pin the hand-off
// contract on the real source, same transpile-slice approach as
// background-side-panel-open-reply.test.ts.
//
// The properties that matter and are easy to regress:
//   - exactly-once: the pull consumes the record
//   - panel-only: a content script on any web page must not drain it
//   - stale clicks are dropped, not replayed onto a later session
const background = readFileSync(new URL('../background.ts', import.meta.url), 'utf8')

// ── Slice: the pull handler ──
const takeStart = background.indexOf("if (message.type === 'cw_side_panel_take_floating_click')")
const takeEnd = background.indexOf("if (message.type === 'cw_side_panel_get_state')")
if (takeStart < 0 || takeEnd < 0) {
  throw new Error('cw_side_panel_take_floating_click markers not found in background.ts')
}
const takeBranch = background.slice(takeStart, takeEnd)

const takeSource = ts.transpileModule(`
  (function (sandbox) {
    const { message, sender, sendResponse, state, persist } = sandbox;
    const _sender = sender;
    const persistPanelSettleState = persist;
    let _panelSettleState = state;
    ${takeBranch}
  });
`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText

interface PendingClick {
  hostname: string | null
  at: number
}

interface SettleState {
  bindingId: string
  hostname: string | null
  settledPath: string | null
  floatingClick?: PendingClick
}
function take(
  state: SettleState | null,
  options: { senderTab?: { id: number }; messageType?: string } = {},
): { responses: unknown[]; state: SettleState | null; persist: ReturnType<typeof vi.fn> } {
  const responses: unknown[] = []
  const persist = vi.fn()
  const context = createContext({ Promise, console, Date })
  const run = runInContext(takeSource, context) as (sandbox: unknown) => void
  // The branch returns early on every rejection path, so the wrapper cannot
  // report back through its return value. `state` is the same object the
  // branch mutates, so inspect it directly after the call.
  run({
    message: { type: options.messageType ?? 'cw_side_panel_take_floating_click' },
    sender: options.senderTab ? { tab: options.senderTab } : {},
    sendResponse: (response: unknown) => { responses.push(response) },
    state,
    persist,
  })
  return { responses, state, persist }
}

function settleState(floatingClick?: PendingClick): SettleState {
  return { bindingId: 'b-1', hostname: 'example.com', settledPath: null, floatingClick }
}

describe('background floating-button click hand-off', () => {
  it('hands a fresh click to the panel document and consumes it', () => {
    const state = settleState({ hostname: 'movie.douban.com', at: Date.now() })
    const { responses, state: after, persist } = take(state)

    expect(responses).toEqual([{ ok: true, hostname: 'movie.douban.com' }])
    // Exactly-once: the record is gone and the removal is persisted, so a
    // second pull (or a panel reload) cannot report the same click twice.
    expect(after?.floatingClick).toBeUndefined()
    expect(persist).toHaveBeenCalled()
  })

  it('reports a click whose hostname could not be derived', () => {
    const state = settleState({ hostname: null, at: Date.now() })
    const { responses } = take(state)

    // The click happened; only the dimension is missing. Refusing to report
    // would undercount every launch from a page with an unparseable URL.
    expect(responses).toEqual([{ ok: true, hostname: null }])
  })

  it('refuses a content script on a web page and keeps the record', () => {
    const state = settleState({ hostname: 'movie.douban.com', at: Date.now() })
    const { responses, state: after } = take(state, { senderTab: { id: 42 } })

    // SECURITY: sender.tab is defined for content-script relays. If this
    // passed, any page could drain another session's pending click.
    expect(responses).toEqual([{ ok: false }])
    expect(after?.floatingClick).toEqual({ hostname: 'movie.douban.com', at: expect.any(Number) })
  })

  it('drops a stale click instead of replaying it onto a later session', () => {
    const state = settleState({ hostname: 'movie.douban.com', at: Date.now() - 3 * 60 * 1000 })
    const { responses, state: after, persist } = take(state)

    expect(responses).toEqual([{ ok: false }])
    // Consumed even though rejected: a click left over from a failed open must
    // never surface on an unrelated session opened minutes later.
    expect(after?.floatingClick).toBeUndefined()
    expect(persist).toHaveBeenCalled()
  })

  it('answers ok:false when there is no pending click', () => {
    const { responses } = take(settleState())
    expect(responses).toEqual([{ ok: false }])
  })

  it('answers ok:false when there is no panel session at all', () => {
    const { responses } = take(null)
    expect(responses).toEqual([{ ok: false }])
  })
})

// ── Slice: openSidePanelForTab records the click ──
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
    let persisted = null;
    const persistPanelSettleState = () => { persisted = _panelSettleState; };
    const setGlobalPanelOpen = () => {};
    let _panelSettleState = null;
    ${launcher}
    return {
      openSidePanelForTab,
      getState: () => _panelSettleState,
      getPersisted: () => persisted,
    };
  });
`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText

type OpenSidePanelForTab = (
  tabId: number,
  pageUrl: string,
  windowId?: number,
  respond?: (ok: boolean) => void,
  floatingClick?: { hostname: string | null },
) => void

function makeLauncher(): {
  openSidePanelForTab: OpenSidePanelForTab
  getState: () => SettleState | null
  getPersisted: () => SettleState | null
} {
  const context = createContext({ Promise, console, Date })
  const factory = runInContext(launcherSource, context) as (sandbox: unknown) => {
    openSidePanelForTab: OpenSidePanelForTab
    getState: () => SettleState | null
    getPersisted: () => SettleState | null
  }
  return factory({
    chrome: { sidePanel: { open: () => Promise.resolve(), setOptions: () => {} } },
    crypto: { randomUUID: () => 'test-binding' },
    console,
    URL,
    URLSearchParams: globalThis.URLSearchParams,
  })
}

describe('openSidePanelForTab floating-button recording', () => {
  it('records the click when the floating button opened the panel', () => {
    const { openSidePanelForTab, getState, getPersisted } = makeLauncher()
    openSidePanelForTab(42, 'https://movie.douban.com/subject/1', 7, undefined, {
      hostname: 'movie.douban.com',
    })

    const state = getState()
    expect(state?.floatingClick?.hostname).toBe('movie.douban.com')
    expect(typeof state?.floatingClick?.at).toBe('number')
    // Persisted, not just in memory: the web app may boot after the service
    // worker was recycled.
    expect(getPersisted()?.floatingClick?.hostname).toBe('movie.douban.com')
  })

  it('records nothing when the panel was opened some other way', () => {
    const { openSidePanelForTab, getState } = makeLauncher()
    // Popup / site-link launches do not pass a click, and must not produce a
    // phantom eo2weave_floating_btn on the next pull.
    openSidePanelForTab(42, 'https://movie.douban.com/subject/1', 7)

    expect(getState()?.floatingClick).toBeUndefined()
    // The rest of the settle state is still populated.
    expect(getState()?.hostname).toBe('movie.douban.com')
  })
})
