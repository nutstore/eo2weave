import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Side-panel launch analytics.
 *
 * The event name and the `website_domain` property are spelled out rather than
 * imported: a rename is a silent data break in DataFinder (the old name's
 * history cannot be joined to the new one), so the test should fail loudly if
 * someone changes them.
 *
 * The dedupe rule is the part most likely to regress silently: a panel session
 * boots twice whenever the Edge settle protocol re-registers the panel path,
 * and a second "opened" event would inflate every launch metric by ~2x with no
 * visible symptom.
 */

const mocks = vi.hoisted(() => ({
  track: vi.fn(),
  enabled: true,
  mode: true,
  binding: 'binding-1' as string | null,
  hostname: 'movie.douban.com' as string | null,
  entry: 'floating_btn' as 'floating_btn' | 'extension_popup' | 'site_link' | null,
}))

vi.mock('@/lib/analytics', () => ({
  track: mocks.track,
  // Real implementation, so the hostname contract is exercised end to end.
  toReportableDomain: (raw: string | null | undefined) => {
    if (!raw) return null
    const candidate = raw.trim().toLowerCase()
    if (!/^[a-z0-9.-]+$/.test(candidate)) return null
    if (!candidate.includes('.')) return null
    return candidate
  },
}))
vi.mock('@/lib/analytics/config', () => ({
  getAnalyticsConfig: () => ({ enabled: mocks.enabled }),
}))
vi.mock('@/agent/workspace-assistant-context', () => ({
  isSidePanelMode: () => mocks.mode,
  getSidePanelBindingId: () => mocks.binding,
  getSidePanelHostname: () => mocks.hostname,
  getSidePanelEntry: () => mocks.entry,
}))

const { SidePanelSessionTracker } = await import('../SidePanelSessionTracker')

const REPORTED_KEY = 'cw-analytics-sidepanel-reported'

function mount(): void {
  render(<SidePanelSessionTracker />)
}

beforeEach(() => {
  mocks.track.mockClear()
  mocks.enabled = true
  mocks.mode = true
  mocks.binding = 'binding-1'
  mocks.hostname = 'movie.douban.com'
  mocks.entry = 'floating_btn'
  window.sessionStorage.clear()
})

afterEach(() => {
  cleanup()
})

describe('SidePanelSessionTracker', () => {
  it('reports a launch with the upstream hostname', () => {
    mount()

    expect(mocks.track).toHaveBeenCalledTimes(1)
    expect(mocks.track).toHaveBeenCalledWith('eo2weave_sidebar_open', {
      website_domain: 'movie.douban.com',
      entry_type: 'floating_btn',
    })
  })

  it('does not report outside side-panel mode', () => {
    mocks.mode = false
    mount()

    expect(mocks.track).not.toHaveBeenCalled()
  })

  it('does not report when analytics is disabled, and does not burn the binding', () => {
    mocks.enabled = false
    mount()

    expect(mocks.track).not.toHaveBeenCalled()
    // Burning the key while disabled would lose this launch forever once an
    // app_id is configured.
    expect(window.sessionStorage.getItem(REPORTED_KEY)).toBeNull()
  })

  it('reports once per binding, so a settle reload cannot double-count', () => {
    mount()
    expect(mocks.track).toHaveBeenCalledTimes(1)

    // The settle protocol reloads the panel document with the SAME binding.
    cleanup()
    mount()
    expect(mocks.track).toHaveBeenCalledTimes(1)
  })

  it('reports again for a new launch, which gets a new binding', () => {
    mount()
    expect(mocks.track).toHaveBeenCalledTimes(1)

    cleanup()
    mocks.binding = 'binding-2'
    mount()
    expect(mocks.track).toHaveBeenCalledTimes(2)
  })

  it('still reports the launch when the hostname cannot be normalised', () => {
    // A popup launch with no active tab, or an unparseable origin. The launch
    // is real; only the dimension is missing.
    mocks.hostname = null
    mount()

    expect(mocks.track).toHaveBeenCalledWith('eo2weave_sidebar_open', {
      website_domain: undefined,
      entry_type: 'floating_btn',
    })
  })

  it('drops a hostname that is not a plausible domain', () => {
    mocks.hostname = 'localhost'
    mount()

    expect(mocks.track).toHaveBeenCalledWith('eo2weave_sidebar_open', {
      website_domain: undefined,
      entry_type: 'floating_btn',
    })
  })

  it('reports each entry point distinctly', () => {
    // The whole reason the extension passes an `entry` parameter: without it
    // the three launch paths are byte-identical and the dashboard cannot tell
    // which surface is actually being used.
    for (const entry of ['floating_btn', 'extension_popup', 'site_link'] as const) {
      cleanup()
      window.sessionStorage.clear()
      mocks.track.mockClear()
      mocks.entry = entry

      mount()

      expect(mocks.track).toHaveBeenCalledWith('eo2weave_sidebar_open', {
        website_domain: 'movie.douban.com',
        entry_type: entry,
      })
    }
  })

  it('omits entry_type when the launching extension did not send one', () => {
    // An extension older than the `entry` parameter still opens the panel; the
    // launch is real, only the dimension is missing.
    mocks.entry = null
    mount()

    expect(mocks.track).toHaveBeenCalledWith('eo2weave_sidebar_open', {
      website_domain: 'movie.douban.com',
      entry_type: undefined,
    })
  })

  it('does nothing when the binding is missing', () => {
    mocks.binding = null
    mount()

    expect(mocks.track).not.toHaveBeenCalled()
  })
})
