import { describe, it, expect } from 'vitest'
import {
  formatBytes,
  formatClockFromSeconds,
  formatDateTime,
  formatDuration,
  formatTokens,
  formatTokensCompact,
  shortPath,
} from './utils'

describe('formatBytes', () => {
  it('should format 0 bytes correctly', () => {
    expect(formatBytes(0)).toBe('0 B')
  })

  it('should format bytes correctly', () => {
    expect(formatBytes(500)).toBe('500 B')
  })

  it('should format kilobytes correctly', () => {
    expect(formatBytes(1024)).toBe('1.0 KB')
    expect(formatBytes(1536)).toBe('1.5 KB')
  })

  it('should format megabytes correctly', () => {
    expect(formatBytes(1024 * 1024)).toBe('1.0 MB')
    expect(formatBytes(2.5 * 1024 * 1024)).toBe('2.5 MB')
  })

  it('should format gigabytes correctly', () => {
    expect(formatBytes(1024 * 1024 * 1024)).toBe('1.0 GB')
  })

  it('should format terabytes correctly', () => {
    expect(formatBytes(1024 * 1024 * 1024 * 1024)).toBe('1.0 TB')
  })

  it('should round to a single decimal place', () => {
    // The per-module formatters this canonical one replaced all rounded to
    // one decimal, so the dedupe must not change displayed sizes.
    expect(formatBytes(1280)).toBe('1.3 KB')
    expect(formatBytes(1234)).toBe('1.2 KB')
    expect(formatBytes(1234567)).toBe('1.2 MB')
  })

  it('should keep the unit boundary on the larger side', () => {
    expect(formatBytes(1023)).toBe('1023 B')
    expect(formatBytes(1024)).toBe('1.0 KB')
    expect(formatBytes(1024 * 1024 - 1)).toBe('1024.0 KB')
    expect(formatBytes(1024 * 1024)).toBe('1.0 MB')
  })

  it('should reject negative byte counts without producing an invalid unit', () => {
    expect(formatBytes(-1)).toBe('-1 B')
    expect(formatBytes(-2048)).toBe('-2048 B')
    expect(formatBytes(-1024)).toBe('-1024 B')
  })

  it('should fall back to 0 B for non-finite byte counts', () => {
    expect(formatBytes(NaN)).toBe('0 B')
    expect(formatBytes(Infinity)).toBe('0 B')
    expect(formatBytes(-Infinity)).toBe('0 B')
  })

  it('should cap at the largest supported unit', () => {
    expect(formatBytes(1024 ** 5)).toBe('1024.0 TB')
  })
})

describe('formatDuration', () => {
  it('should format milliseconds correctly', () => {
    expect(formatDuration(100)).toBe('100ms')
    expect(formatDuration(999)).toBe('999ms')
  })

  it('should format seconds correctly', () => {
    expect(formatDuration(1000)).toBe('1.0s')
    expect(formatDuration(1500)).toBe('1.5s')
    expect(formatDuration(5432)).toBe('5.4s')
  })

  it('should format minutes correctly', () => {
    expect(formatDuration(60000)).toBe('1m 0s')
    expect(formatDuration(65000)).toBe('1m 5s')
    expect(formatDuration(125000)).toBe('2m 5s')
  })

  it('should format hours correctly', () => {
    expect(formatDuration(3600000)).toBe('1h 0m 0s')
    expect(formatDuration(3661000)).toBe('1h 1m 1s')
  })

  it('should handle zero duration', () => {
    expect(formatDuration(0)).toBe('0ms')
  })
})

describe('shortPath', () => {
  it('should leave paths with at most three segments unchanged', () => {
    expect(shortPath('src/lib/utils.ts')).toBe('src/lib/utils.ts')
    expect(shortPath('src/lib')).toBe('src/lib')
  })

  it('should collapse longer paths to the trailing three segments', () => {
    expect(shortPath('src/web/lib/utils.ts')).toBe('...web/lib/utils.ts')
  })
})

describe('formatTokens', () => {
  it('should keep counts below one thousand as plain numbers', () => {
    expect(formatTokens(999)).toBe('999')
  })

  it('should preserve the current precision at the K boundary', () => {
    expect(formatTokens(1000)).toBe('1.00K')
    expect(formatTokens(9999)).toBe('10.00K')
    expect(formatTokens(10000)).toBe('10.0K')
    expect(formatTokens(999_949)).toBe('999.9K')
  })

  it('should switch to millions at the K-to-M cutoff', () => {
    expect(formatTokens(999_950)).toBe('1.00M')
    expect(formatTokens(1_234_567)).toBe('1.23M')
  })
})

describe('formatTokensCompact', () => {
  it('should round to whole K and M units without decimals', () => {
    expect(formatTokensCompact(999)).toBe('999')
    expect(formatTokensCompact(1000)).toBe('1K')
    expect(formatTokensCompact(1499)).toBe('1K')
    expect(formatTokensCompact(1500)).toBe('2K')
    expect(formatTokensCompact(1_500_000)).toBe('2M')
  })
})

describe('formatDateTime', () => {
  it('should return a dash for falsy timestamps', () => {
    expect(formatDateTime()).toBe('-')
    expect(formatDateTime(null)).toBe('-')
    expect(formatDateTime(0)).toBe('-')
  })
})

describe('formatClockFromSeconds', () => {
  it('should format seconds using the current runtime locale', () => {
    const seconds = 3661
    const expected = new Date(seconds * 1000).toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })

    expect(formatClockFromSeconds(seconds)).toBe(expected)
  })
})
