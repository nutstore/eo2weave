import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Analytics facade (lib/analytics/index.ts).
 *
 * The behaviours guarded here are the ones that fail SILENTLY in production:
 *   - a cached `collectEvent` reference (documented SDK footgun) → every event
 *     is dropped with no error anywhere;
 *   - analytics enabled without an app_id → the SDK initialises against
 *     garbage;
 *   - a thrown error inside tracking escaping into product code.
 */
describe('lib/analytics facade', () => {
  const collectEvent = vi.fn()

  const load = async () => {
    const mod = await import('../index')
    mod.__resetAnalyticsForTests()
    return mod
  }

  const cnConfig = (overrides: Partial<import('../config').AnalyticsConfig> = {}) => ({
    enabled: true,
    appId: 123456,
    channel: 'cn' as const,
    scriptSrc: 'https://example.com/collect.js',
    log: false,
    ...overrides,
  })

  beforeEach(() => {
    collectEvent.mockReset()
    ;(window as unknown as { collectEvent?: unknown }).collectEvent = collectEvent
  })

  afterEach(() => {
    delete (window as unknown as { collectEvent?: unknown }).collectEvent
    vi.restoreAllMocks()
  })

  describe('initAnalytics', () => {
    it('does nothing at all when analytics is disabled', async () => {
      const { initAnalytics, isAnalyticsReady } = await load()
      initAnalytics(cnConfig({ enabled: false, appId: null }))
      expect(collectEvent).not.toHaveBeenCalled()
      expect(isAnalyticsReady()).toBe(false)
    })

    it('initialises with channel cn and no channel_domain', async () => {
      const { initAnalytics, isAnalyticsReady } = await load()
      initAnalytics(cnConfig())

      const [command, options] = collectEvent.mock.calls[0]
      expect(command).toBe('init')
      expect(options).toMatchObject({ app_id: 123456, channel: 'cn' })
      // `channel` and `channel_domain` are mutually exclusive — setting the
      // domain would make the SDK ignore the channel.
      expect(options).not.toHaveProperty('channel_domain')
      // Auto-tracking would harvest DOM text (file names, message content).
      expect(options).toMatchObject({ autotrack: false, spa: true })
      // Automatic page views are off: the product team wants one controlled
      // definition per metric, and `weblp_eo2weave` is the landing-page one.
      expect(options).toMatchObject({ disable_auto_pv: true })
      expect(isAnalyticsReady()).toBe(true)
    })

    it('installs the filterEvent safety net before start', async () => {
      const { initAnalytics } = await load()
      initAnalytics(cnConfig())

      const commands = collectEvent.mock.calls.map((call) => call[0])
      expect(commands).toEqual(['init', 'filterEvent', 'start'])
      // `start` must come last: it is what releases buffered events.
      expect(commands.indexOf('start')).toBe(commands.length - 1)
    })

    it('is idempotent — a second mount does not re-initialise', async () => {
      const { initAnalytics } = await load()
      initAnalytics(cnConfig())
      const firstCount = collectEvent.mock.calls.length
      initAnalytics(cnConfig())
      expect(collectEvent.mock.calls.length).toBe(firstCount)
    })

    it('stays inert (with a warning) when the loader stub is missing', async () => {
      delete (window as unknown as { collectEvent?: unknown }).collectEvent
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const { initAnalytics, isAnalyticsReady } = await load()

      initAnalytics(cnConfig())
      expect(isAnalyticsReady()).toBe(false)
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('collectEvent is unavailable'))
    })

    it('never throws into the app when the SDK throws', async () => {
      collectEvent.mockImplementation(() => {
        throw new Error('sdk exploded')
      })
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const { initAnalytics, isAnalyticsReady } = await load()

      expect(() => initAnalytics(cnConfig())).not.toThrow()
      expect(isAnalyticsReady()).toBe(false)
      expect(warn).toHaveBeenCalled()
    })
  })

  describe('track', () => {
    it('reports a declared event with its sanitised payload', async () => {
      const { track } = await load()
      track('app_open', { surface: 'web', has_extension: true, is_first_visit: false })
      expect(collectEvent).toHaveBeenCalledWith('app_open', {
        surface: 'web',
        has_extension: true,
        is_first_visit: false,
      })
    })

    it('drops undeclared properties before they reach the SDK', async () => {
      const { track } = await load()
      track('app_open', {
        surface: 'web',
        // Not in the dictionary — must not be reported.
        prompt: 'my secret instructions',
        file_path: '/Users/me/notes.md',
      } as never)
      expect(collectEvent).toHaveBeenCalledWith('app_open', { surface: 'web' })
    })

    it('drops unknown event names and warns', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const { track } = await load()
      track('not_an_event' as never, {} as never)
      expect(collectEvent).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('unknown event'))
    })

    it('re-reads window.collectEvent on every call (no cached reference)', async () => {
      const { track } = await load()
      const stub = vi.fn()
      ;(window as unknown as { collectEvent?: unknown }).collectEvent = stub

      // This is the documented SDK footgun: caching the reference keeps
      // pointing at the pre-load queue stub and silently loses every event.
      track('app_open', { surface: 'web', has_extension: false, is_first_visit: true })
      expect(stub).toHaveBeenCalledTimes(1)
      expect(collectEvent).not.toHaveBeenCalled()
    })

    it('never throws when the SDK throws', async () => {
      collectEvent.mockImplementation(() => {
        throw new Error('boom')
      })
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const { track } = await load()
      expect(() =>
        track('app_open', { surface: 'web', has_extension: false, is_first_visit: true }),
      ).not.toThrow()
      expect(warn).toHaveBeenCalled()
    })
  })

  describe('identify', () => {
    it('sets user_unique_id', async () => {
      const { identify } = await load()
      identify('u_123')
      expect(collectEvent).toHaveBeenCalledWith('config', { user_unique_id: 'u_123' })
    })

    it('clears with null, never with an empty string', async () => {
      const { identify } = await load()
      identify(null)
      // The SDK silently IGNORES 'null'/'undefined'/'0'/''/'None' — an empty
      // string would look like a logout while keeping the previous id.
      expect(collectEvent).toHaveBeenCalledWith('config', { user_unique_id: null })
    })
  })

  describe('trackBeforeUnload', () => {
    it('uses beconEvent so the report survives an immediate navigation', async () => {
      const { trackBeforeUnload } = await load()
      trackBeforeUnload('app_open', { surface: 'web', has_extension: false, is_first_visit: false })
      expect(collectEvent).toHaveBeenCalledWith('beconEvent', 'app_open', {
        surface: 'web',
        has_extension: false,
        is_first_visit: false,
      })
    })
  })

  describe('trackOnce', () => {
    beforeEach(() => {
      window.localStorage.clear()
    })

    it('reports once and then stays silent', async () => {
      const { initAnalytics, trackOnce } = await load()
      initAnalytics(cnConfig())
      collectEvent.mockClear()

      trackOnce('eo2weave_ai_first_request')
      trackOnce('eo2weave_ai_first_request')

      expect(collectEvent).toHaveBeenCalledTimes(1)
      expect(collectEvent).toHaveBeenCalledWith('eo2weave_ai_first_request', {})
    })

    it('tracks each event independently', async () => {
      const { initAnalytics, trackOnce } = await load()
      initAnalytics(cnConfig())
      collectEvent.mockClear()

      trackOnce('eo2weave_ai_first_request')
      trackOnce('eo2weave_extension_first_start')

      expect(collectEvent).toHaveBeenCalledTimes(2)
    })

    it('does NOT burn the flag while analytics is disabled', async () => {
      const { initAnalytics, trackOnce } = await load()
      initAnalytics(cnConfig({ enabled: false, appId: null }))

      trackOnce('eo2weave_ai_first_request')
      expect(collectEvent).not.toHaveBeenCalled()
      // The flag must still be unset, or the event could never fire after
      // analytics is switched on.
      expect(window.localStorage.getItem('cw-analytics-once:eo2weave_ai_first_request')).toBeNull()
    })
  })

  describe('trackOncePerDay', () => {
    beforeEach(() => {
      window.localStorage.clear()
    })

    it('reports once per local calendar day', async () => {
      const { initAnalytics, trackOncePerDay } = await load()
      initAnalytics(cnConfig())
      collectEvent.mockClear()

      trackOncePerDay('eo2weave_ai_request')
      trackOncePerDay('eo2weave_ai_request')
      expect(collectEvent).toHaveBeenCalledTimes(1)

      // A stale day key (last century) allows the next report.
      window.localStorage.setItem('cw-analytics-day:eo2weave_ai_request', '2000-01-01')
      trackOncePerDay('eo2weave_ai_request')
      expect(collectEvent).toHaveBeenCalledTimes(2)
    })

    it('does not report when storage is unavailable', async () => {
      const { initAnalytics, trackOncePerDay } = await load()
      initAnalytics(cnConfig())
      collectEvent.mockClear()

      const getItem = vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => {
        throw new Error('storage disabled')
      })
      trackOncePerDay('eo2weave_ai_request')
      getItem.mockRestore()

      // Without a place to remember the day, every send would look like the
      // first of the day and the metric would be meaningless.
      expect(collectEvent).not.toHaveBeenCalled()
    })
  })

  describe('toReportableDomain', () => {
    it('reduces a URL to its hostname', async () => {
      const { toReportableDomain } = await load()
      expect(toReportableDomain('https://movie.douban.com/subject/1?x=2')).toBe('movie.douban.com')
      expect(toReportableDomain('http://Movie.Douban.COM:8080/a')).toBe('movie.douban.com')
      expect(toReportableDomain('movie.douban.com')).toBe('movie.douban.com')
    })

    it('rejects values that are not hostnames', async () => {
      const { toReportableDomain } = await load()
      expect(toReportableDomain(null)).toBeNull()
      expect(toReportableDomain('')).toBeNull()
      expect(toReportableDomain('localhost')).toBeNull()
      expect(toReportableDomain('/subject/1')).toBeNull()
    })

    it('drops a hostname too long to report without truncation', async () => {
      const { toReportableDomain } = await load()
      // A truncated hostname is a DIFFERENT hostname, so it must be dropped
      // rather than silently corrupted.
      expect(toReportableDomain(`${'a'.repeat(70)}.com`)).toBeNull()
    })
  })

  describe('detectSurface', () => {
    const setUrl = (url: string) => {
      window.history.replaceState({}, '', url)
    }

    it('detects the extension side panel from the launch query', async () => {
      const { detectSurface } = await load()
      setUrl('/projects?source=side_panel')
      expect(detectSurface()).toBe('side_panel')
    })

    it('detects the side panel from a hash query', async () => {
      const { detectSurface } = await load()
      setUrl('/projects?x=1#/chats?source=side_panel')
      expect(detectSurface()).toBe('side_panel')
    })

    it('defaults to web', async () => {
      const { detectSurface } = await load()
      setUrl('/projects')
      expect(detectSurface()).toBe('web')
    })
  })
})
