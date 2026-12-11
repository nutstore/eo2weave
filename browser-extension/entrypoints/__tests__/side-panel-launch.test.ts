// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { registerSidePanelLaunch } from '../../lib/side-panel-launch'

// #487 gap 1: the launch click suppresses the navigation up front (the
// user gesture must reach chrome.sidePanel.open from the background), so
// the link destination is only restored via the background's reply. These
// tests pin the reply contract: ok → stay on the page, failure/lost reply →
// follow the link.
const CW_ORIGIN = 'https://weave.eo2suite.com'
const OTHER_ORIGIN = 'https://example.com'

function createLink(origin: string): HTMLAnchorElement {
  const link = document.createElement('a')
  link.href = `${origin}/some/path?x=1`
  link.setAttribute('data-creatorweave-open', '')
  link.textContent = 'Open in side panel'
  document.body.appendChild(link)
  return link
}

function trustedClick(link: HTMLAnchorElement): MouseEvent {
  // Synthetic MouseEvents carry isTrusted=false; the handler ignores
  // untrusted events, so the flag is overridden the way a real click
  // would report it.
  const event = new MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    button: 0,
  })
  Object.defineProperty(event, 'isTrusted', { value: true })
  link.dispatchEvent(event)
  return event
}

async function click(link: HTMLAnchorElement): Promise<void> {
  trustedClick(link)
  // The reply handling (and the fallback navigation) runs on microtasks.
  await Promise.resolve()
  await Promise.resolve()
}

let cleanup: (() => void) | undefined

beforeEach(() => {
  document.body.innerHTML = ''
  cleanup?.()
  cleanup = undefined
  // happy-dom keeps one window per file; earlier tests may have navigated.
  window.location.href = 'about:blank'
})

describe('registerSidePanelLaunch failure fallback (#487)', () => {
  it('follows the link destination when the background replies ok:false', async () => {
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn().mockResolvedValue({ ok: false }),
      },
    })
    cleanup = registerSidePanelLaunch()
    const link = createLink(CW_ORIGIN)
    await click(link)

    expect(window.location.href).toBe(`${CW_ORIGIN}/some/path?x=1`)
    vi.unstubAllGlobals()
  })

  it('stays on the page when the background confirms the launch (ok:true)', async () => {
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn().mockResolvedValue({ ok: true }),
      },
    })
    cleanup = registerSidePanelLaunch()
    const link = createLink(CW_ORIGIN)
    await click(link)

    expect(window.location.href).toBe('about:blank')
    vi.unstubAllGlobals()
  })

  it('follows the link destination when the reply channel is lost (rejected sendMessage)', async () => {
    // e.g. a background build without the failure reply: the port closes
    // without sendResponse and Chrome rejects the message promise.
    // Pre-attach a no-op catch to the shared rejection so vitest does not
    // flag the raw promise as unhandled; the handler attaches its own catch.
    const rejection = Promise.reject(new Error('The message port closed before a response was received.'))
    rejection.catch(() => {})
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn(() => rejection),
      },
    })
    cleanup = registerSidePanelLaunch()
    const link = createLink(CW_ORIGIN)
    await click(link)

    expect(window.location.href).toBe(`${CW_ORIGIN}/some/path?x=1`)
    vi.unstubAllGlobals()
  })

  it('leaves the default navigation intact when the message cannot be sent (invalidated context)', async () => {
    // The synchronous throw happens before preventDefault, so the anchor's
    // default behavior (following the link) survives — same as a real
    // browser with a dead extension context.
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn(() => {
          throw new Error('Extension context invalidated.')
        }),
      },
    })
    cleanup = registerSidePanelLaunch()
    const link = createLink(CW_ORIGIN)
    const event = trustedClick(link)

    expect(event.defaultPrevented).toBe(false)
    vi.unstubAllGlobals()
  })

  it('does not intercept non-CreatorWeave links', async () => {
    const sendMessage = vi.fn()
    vi.stubGlobal('chrome', {
      runtime: { sendMessage },
    })
    cleanup = registerSidePanelLaunch()
    const link = createLink(OTHER_ORIGIN)
    await click(link)

    expect(sendMessage).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('prevents the default navigation while the launch is pending', async () => {
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn().mockReturnValue(new Promise(() => {})),
      },
    })
    cleanup = registerSidePanelLaunch()
    const link = createLink(CW_ORIGIN)
    const event = trustedClick(link)

    expect(event.defaultPrevented).toBe(true)
    vi.unstubAllGlobals()
  })
})
