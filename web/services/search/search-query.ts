/**
 * search-query.ts - Parse Discord-style message search queries.
 *
 * The search box accepts free text plus inline filters, in any order:
 *
 *   from:me | from:user | from:ai | from:assistant
 *   in:<project or conversation name>      (quoted form: in:"My Project")
 *   before:YYYY-MM-DD                      (whole day included)
 *   after:YYYY-MM-DD                       (whole day included)
 *
 * Unknown or malformed filters are NOT errors: the token stays in the free
 * text so the user sees why nothing matched instead of silently losing input.
 */

export type SearchRole = 'user' | 'assistant'

export interface ParsedSearchQuery {
  /** Free text with the recognized filters stripped out. */
  text: string
  /** Message role filter, or null when `from:` was not used. */
  role: SearchRole | null
  /** Project OR conversation title filter (case-insensitive substring). */
  scope: string | null
  /** Inclusive lower bound on message timestamp (epoch ms). */
  after: number | null
  /** Inclusive upper bound on message timestamp (epoch ms, end of that day). */
  before: number | null
}

const EMPTY: ParsedSearchQuery = {
  text: '',
  role: null,
  scope: null,
  after: null,
  before: null,
}

/**
 * Split on whitespace while keeping quoted segments intact.
 * Quotes are stripped from the result.
 */
function tokenize(raw: string): string[] {
  const tokens: string[] = []
  let current = ''
  let inQuotes = false

  for (const ch of raw) {
    if (ch === '"') {
      inQuotes = !inQuotes
      continue
    }
    if (!inQuotes && /\s/.test(ch)) {
      if (current) {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += ch
  }
  if (current) tokens.push(current)
  return tokens
}

/**
 * Parse `YYYY-MM-DD` (local time) into epoch ms.
 * A non-existent calendar date (e.g. 2026-02-30) is rejected so the filter
 * falls back to free text instead of silently normalizing to another day.
 * `endOfDay` shifts the result to the last millisecond of that day so a
 * `before:` bound includes everything the user saw on that date.
 */
function parseDay(value: string, endOfDay: boolean): number | null {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const start = new Date(year, month - 1, day)
  if (Number.isNaN(start.getTime()) || start.getDate() !== day) return null
  // new Date(y, m, d+1) - 1 instead of +24h-1ms: a DST transition inside the
  // day makes that day 23 or 25 hours, and the ±1h error moves the bound.
  return endOfDay ? new Date(year, month - 1, day + 1).getTime() - 1 : start.getTime()
}

function parseRole(value: string): SearchRole | null {
  const normalized = value.toLowerCase()
  if (normalized === 'me' || normalized === 'user' || normalized === '我') return 'user'
  if (normalized === 'ai' || normalized === 'assistant' || normalized === 'bot') return 'assistant'
  return null
}

export function parseSearchQuery(raw: string): ParsedSearchQuery {
  const trimmed = raw.trim()
  if (!trimmed) return EMPTY

  const freeText: string[] = []
  let role: SearchRole | null = null
  let scope: string | null = null
  let after: number | null = null
  let before: number | null = null

  for (const token of tokenize(trimmed)) {
    const separator = token.indexOf(':')
    if (separator <= 0) {
      freeText.push(token)
      continue
    }

    const key = token.slice(0, separator).toLowerCase()
    const value = token.slice(separator + 1).trim()
    if (!value) {
      freeText.push(token)
      continue
    }

    let consumed = true
    switch (key) {
      case 'from': {
        const parsed = parseRole(value)
        if (parsed) role = parsed
        else consumed = false
        break
      }
      case 'in':
        scope = value
        break
      case 'after': {
        const parsed = parseDay(value, false)
        if (parsed !== null) after = parsed
        else consumed = false
        break
      }
      case 'before': {
        const parsed = parseDay(value, true)
        if (parsed !== null) before = parsed
        else consumed = false
        break
      }
      default:
        consumed = false
    }

    if (!consumed) freeText.push(token)
  }

  return {
    text: freeText.join(' ').trim(),
    role,
    scope,
    after,
    before,
  }
}

/** True when the query carries no free text and no filter — nothing to search. */
export function isEmptySearchQuery(parsed: ParsedSearchQuery): boolean {
  return (
    !parsed.text && !parsed.role && !parsed.scope && parsed.after === null && parsed.before === null
  )
}

export interface SnippetParts {
  prefix: string
  match: string
  suffix: string
}

/**
 * Build a snippet around the first case-insensitive occurrence of `query`.
 * Returns null when the text does not contain the query (e.g. the row matched
 * on metadata only).
 */
export function buildSnippet(text: string, query: string, contextChars = 60): SnippetParts | null {
  if (!query) return null
  const index = text.toLowerCase().indexOf(query.toLowerCase())
  if (index === -1) return null

  const start = Math.max(0, index - contextChars)
  const end = Math.min(text.length, index + query.length + contextChars)

  return {
    prefix: (start > 0 ? '…' : '') + text.slice(start, index),
    match: text.slice(index, index + query.length),
    suffix: text.slice(index + query.length, end) + (end < text.length ? '…' : ''),
  }
}
