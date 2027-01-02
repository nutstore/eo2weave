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
})
