import { describe, expect, it } from 'vitest'
import {
  ANALYTICS_EVENTS,
  ANALYTICS_PROPERTY_ALLOW_LIST,
  ANALYTICS_STRING_PROPERTY_MAX_LENGTH,
} from '../events'
import { filterAnalyticsBatches, isAnalyticsEventName, sanitizeProps } from '../sanitize'

/**
 * The dictionary IS the privacy boundary, so these tests are about what must
 * NOT get through. Each case corresponds to a real leak class in this
 * product: file paths, conversation text, credentials.
 */
describe('lib/analytics/sanitize', () => {
  describe('event names', () => {
    it('accepts every declared event', () => {
      for (const name of ANALYTICS_EVENTS) {
        expect(isAnalyticsEventName(name)).toBe(true)
      }
    })

    it('rejects undeclared events and SDK-internal command names', () => {
      expect(isAnalyticsEventName('not_an_event')).toBe(false)
      // These are SDK API commands, not events — reporting them would break
      // the SDK and pollute the schema.
      expect(isAnalyticsEventName('init')).toBe(false)
      expect(isAnalyticsEventName('start')).toBe(false)
      expect(isAnalyticsEventName('config')).toBe(false)
      expect(isAnalyticsEventName('')).toBe(false)
    })

    it('uses only lowercase letters, digits and underscores', () => {
      for (const name of ANALYTICS_EVENTS) {
        expect(name).toMatch(/^[a-z][a-z0-9_]*$/)
      }
    })

    it('declares an allow-list for every event', () => {
      for (const name of ANALYTICS_EVENTS) {
        // Param-less events legitimately declare an empty list.
        expect(Array.isArray(ANALYTICS_PROPERTY_ALLOW_LIST[name])).toBe(true)
      }
    })

    it('declares at least one param-less event (the plan has several)', () => {
      const paramless = ANALYTICS_EVENTS.filter(
        (name) => ANALYTICS_PROPERTY_ALLOW_LIST[name].length === 0,
      )
      expect(paramless.length).toBeGreaterThan(0)
    })
  })

  describe('sanitizeProps', () => {
    it('returns null for an unknown event', () => {
      expect(sanitizeProps('mystery_event', { a: 1 })).toBeNull()
    })

    it('returns an empty payload when no props are given', () => {
      expect(sanitizeProps('app_open')).toEqual({})
    })

    it('keeps declared properties', () => {
      const out = sanitizeProps('app_open', {
        surface: 'web',
        has_extension: true,
        is_first_visit: false,
      })
      expect(out).toEqual({ surface: 'web', has_extension: true, is_first_visit: false })
    })

    it('drops undeclared properties — this is the leak guard', () => {
      const out = sanitizeProps('app_open', {
        surface: 'web',
        // Every one of these would be a privacy incident.
        file_path: '/Users/me/secret-project/notes.md',
        prompt: 'summarise my tax return',
        api_key: 'sk-live-123',
        project_name: 'Acme acquisition',
      })
      expect(out).toEqual({ surface: 'web' })
    })

    it('drops nested objects, arrays and functions', () => {
      const out = sanitizeProps('app_open', {
        surface: 'web',
        // Not declared, and not primitive either.
        meta: { nested: true },
        list: [1, 2, 3],
        fn: () => {},
      })
      expect(out).toEqual({ surface: 'web' })
    })

    it('drops undefined and non-finite numbers', () => {
      expect(sanitizeProps('app_open', { surface: undefined })).toEqual({})
      expect(sanitizeProps('app_open', { surface: Number.NaN as unknown as string })).toEqual({})
    })

    it('preserves booleans and finite numbers', () => {
      const out = sanitizeProps('app_open', { has_extension: false, is_first_visit: true })
      expect(out).toEqual({ has_extension: false, is_first_visit: true })
    })
  })

  describe('filterAnalyticsBatches (SDK filterEvent hook)', () => {
    const batch = (events: Array<{ event: string; params: Record<string, unknown> }>) => [
      { events, user: {}, header: {} },
    ]

    it('strips undeclared params from events this module owns', () => {
      const input = batch([
        {
          event: 'app_open',
          params: { surface: 'web', file_path: '/a/b.md', prompt: 'secret' },
        },
      ])
      const out = filterAnalyticsBatches(input) as typeof input
      expect(out[0].events[0].params).toEqual({ surface: 'web' })
    })

    it('clamps long strings in a string-typed property', () => {
      // A future event may carry a catalog id; the net must still bound it.
      const long = 'x'.repeat(ANALYTICS_STRING_PROPERTY_MAX_LENGTH + 100)
      const input = batch([{ event: 'app_open', params: { surface: long } }])
      const out = filterAnalyticsBatches(input) as typeof input
      expect((out[0].events[0].params.surface as string).length).toBe(
        ANALYTICS_STRING_PROPERTY_MAX_LENGTH,
      )
    })

    it('leaves predefined and SDK-internal events untouched', () => {
      // auto-PV must keep url/title/referrer or page analytics breaks.
      const input = batch([
        {
          event: 'predefine_pageview',
          params: { url: 'https://weave.eo2suite.cn/projects', title: 'Projects' },
        },
        { event: 'bav2b_page', params: { url_path: '/projects' } },
      ])
      const out = filterAnalyticsBatches(input) as typeof input
      expect(out[0].events[0].params).toEqual({
        url: 'https://weave.eo2suite.cn/projects',
        title: 'Projects',
      })
      expect(out[0].events[1].params).toEqual({ url_path: '/projects' })
    })

    it('is defensive about malformed input', () => {
      expect(filterAnalyticsBatches(null)).toBeNull()
      expect(filterAnalyticsBatches('nope')).toBe('nope')
      expect(filterAnalyticsBatches([null, 42, {}])).toEqual([null, 42, {}])
      expect(filterAnalyticsBatches([{ events: 'not-an-array' }])).toEqual([
        { events: 'not-an-array' },
      ])
    })

    it('preserves the batch envelope (user/header) so the SDK can still submit', () => {
      const input = [
        {
          events: [{ event: 'app_open', params: { surface: 'web' } }],
          user: { u: 1 },
          header: { h: 2 },
        },
      ]
      const out = filterAnalyticsBatches(input) as typeof input
      expect(out[0].user).toEqual({ u: 1 })
      expect(out[0].header).toEqual({ h: 2 })
    })
  })
})
