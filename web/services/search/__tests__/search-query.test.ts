/**
 * Tests for the Discord-style query parser and snippet builder.
 *
 * These are pure functions, so the assertions pin the contract the search
 * dialog and the SQL layer both depend on:
 * - recognized filters are stripped from the free text,
 * - malformed filters stay in the free text (never silently dropped),
 * - `before:` covers the whole named day,
 * - snippets center on the first case-insensitive match.
 */

import { describe, expect, it } from 'vitest'
import { buildSnippet, isEmptySearchQuery, parseSearchQuery } from '../search-query'

describe('parseSearchQuery', () => {
  it('returns an empty query for blank input', () => {
    expect(parseSearchQuery('   ')).toEqual({
      text: '',
      role: null,
      scope: null,
      after: null,
      before: null,
    })
  })

  it('keeps plain text as free text', () => {
    const parsed = parseSearchQuery('react performance')
    expect(parsed.text).toBe('react performance')
    expect(parsed.role).toBeNull()
    expect(parsed.scope).toBeNull()
  })

  it('extracts from: into a role filter and strips it from the text', () => {
    expect(parseSearchQuery('from:me deploy').role).toBe('user')
    expect(parseSearchQuery('from:ai deploy').role).toBe('assistant')
    expect(parseSearchQuery('from:assistant deploy').text).toBe('deploy')
  })

  it('extracts in: including the quoted form', () => {
    expect(parseSearchQuery('in:"My Project" bug').scope).toBe('My Project')
    expect(parseSearchQuery('in:Web bug').scope).toBe('Web')
    expect(parseSearchQuery('in:Web bug').text).toBe('bug')
  })

  it('parses after: as the start of that day', () => {
    const parsed = parseSearchQuery('after:2026-11-01')
    expect(parsed.after).toBe(new Date(2026, 10, 1).getTime())
    expect(parsed.text).toBe('')
  })

  it('parses before: as the end of that day (whole day included)', () => {
    const parsed = parseSearchQuery('before:2026-11-01')
    expect(parsed.before).toBe(new Date(2026, 10, 2).getTime() - 1)
  })

  it('rejects non-existent dates so they fall back to free text', () => {
    expect(parseSearchQuery('before:2026-02-30').before).toBeNull()
    expect(parseSearchQuery('before:2026-02-30').text).toBe('before:2026-02-30')
    expect(parseSearchQuery('after:2026-04-31').after).toBeNull()
    expect(parseSearchQuery('after:2026-04-31').text).toBe('after:2026-04-31')
    expect(parseSearchQuery('before:2025-02-29').before).toBeNull()
    // A real leap day is still accepted.
    expect(parseSearchQuery('before:2024-02-29').before).toBe(new Date(2024, 2, 1).getTime() - 1)
  })

  it('keeps malformed filters in the free text instead of dropping them', () => {
    expect(parseSearchQuery('before:not-a-date').text).toBe('before:not-a-date')
    expect(parseSearchQuery('before:not-a-date').before).toBeNull()
    expect(parseSearchQuery('from:someone').text).toBe('from:someone')
    expect(parseSearchQuery('from:someone').role).toBeNull()
  })

  it('combines free text with every filter', () => {
    const parsed = parseSearchQuery('deploy from:me in:Web after:2026-11-01 before:2026-12-01')
    expect(parsed).toMatchObject({
      text: 'deploy',
      role: 'user',
      scope: 'Web',
      after: new Date(2026, 10, 1).getTime(),
      before: new Date(2026, 11, 2).getTime() - 1,
    })
  })
})

describe('isEmptySearchQuery', () => {
  it('treats text-only and filter-only queries as searchable', () => {
    expect(isEmptySearchQuery(parseSearchQuery(''))).toBe(true)
    expect(isEmptySearchQuery(parseSearchQuery('deploy'))).toBe(false)
    expect(isEmptySearchQuery(parseSearchQuery('from:me'))).toBe(false)
    expect(isEmptySearchQuery(parseSearchQuery('after:2026-11-01'))).toBe(false)
  })
})

describe('buildSnippet', () => {
  it('splits the text around the first case-insensitive match', () => {
    const snippet = buildSnippet('Please Deploy the service today', 'deploy')
    expect(snippet).toEqual({
      prefix: 'Please ',
      match: 'Deploy',
      suffix: ' the service today',
    })
  })

  it('adds ellipses when the match is inside a longer text', () => {
    const text = `${'a'.repeat(200)}needle${'b'.repeat(200)}`
    const snippet = buildSnippet(text, 'needle', 10)
    expect(snippet?.prefix.startsWith('…')).toBe(true)
    expect(snippet?.suffix.endsWith('…')).toBe(true)
    expect(snippet?.match).toBe('needle')
  })

  it('returns null when the text does not contain the query', () => {
    expect(buildSnippet('nothing here', 'needle')).toBeNull()
    expect(buildSnippet('anything', '')).toBeNull()
  })
})
