import { describe, expect, it } from 'vitest'
import { enUS, ja, ko, zhCN } from 'date-fns/locale'
import { getDateFnsLocale } from '../date-locale'

describe('getDateFnsLocale', () => {
  it('maps every app locale id to its date-fns locale', () => {
    expect(getDateFnsLocale('zh-CN')).toBe(zhCN)
    expect(getDateFnsLocale('en-US')).toBe(enUS)
    expect(getDateFnsLocale('ja-JP')).toBe(ja)
    expect(getDateFnsLocale('ko-KR')).toBe(ko)
  })

  it('returns a locale object for every supported Locale value', () => {
    // Locale union: 'zh-CN' | 'en-US' | 'ja-JP' | 'ko-KR' — exhaustive per the
    // record type, but this guards against the map silently growing a drift
    // entry again (the old unquoted ja/ko keys failed exactly this check).
    const allLocales = ['zh-CN', 'en-US', 'ja-JP', 'ko-KR'] as const
    for (const locale of allLocales) {
      expect(getDateFnsLocale(locale)).toBeTruthy()
    }
  })

  it('falls back to zhCN for a locale id missing from the map', () => {
    // Persisted i18n state can carry an id outside the union (pre-rename
    // localStorage). Cast through unknown: the public signature is Locale,
    // the runtime guard must still hold.
    const stale = 'zh-Hans-CN' as unknown as Parameters<typeof getDateFnsLocale>[0]
    expect(getDateFnsLocale(stale)).toBe(zhCN)
  })
})
