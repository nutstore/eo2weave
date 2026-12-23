import { describe, expect, it } from 'vitest'

import { csvHandler } from '../handler'
import { detectDelimiter, parseCsvLine } from '../parser'

describe('detectDelimiter', () => {
  it('prefers comma by default', () => {
    expect(detectDelimiter('a,b,c')).toBe(',')
  })

  it('picks tab when it dominates', () => {
    expect(detectDelimiter('a\tb\tc')).toBe('\t')
  })

  it('picks semicolon and pipe', () => {
    expect(detectDelimiter('a;b;c')).toBe(';')
    expect(detectDelimiter('a|b|c')).toBe('|')
  })

  it('does not count delimiters inside quoted fields', () => {
    expect(detectDelimiter('"a,b,c";x;y')).toBe(';')
  })

  it('honors "" escaped quotes while counting', () => {
    expect(detectDelimiter('"a""b,c";1;2')).toBe(';')
  })

  it('falls back to comma when no candidate appears', () => {
    expect(detectDelimiter('just one field')).toBe(',')
  })
})

describe('parseCsvLine', () => {
  it('splits on the given delimiter', () => {
    expect(parseCsvLine('a,b,c', ',')).toEqual(['a', 'b', 'c'])
  })

  it('keeps quoted delimiters inside fields', () => {
    expect(parseCsvLine('"x,y",z', ',')).toEqual(['x,y', 'z'])
  })

  it('unescapes doubled quotes', () => {
    expect(parseCsvLine('"a""b",c', ',')).toEqual(['a"b', 'c'])
  })

  it('returns null for an open quoted field (multiline continuation)', () => {
    expect(parseCsvLine('"starts and', ',')).toBeNull()
  })

  it('stops at \n and skips \r inside an unquoted field', () => {
    expect(parseCsvLine('a,b\r\n', ',')).toEqual(['a', 'b'])
  })

  it('parses a newline inside a quoted field as content', () => {
    expect(parseCsvLine('"l1\nl2",x', ',')).toEqual(['l1\nl2', 'x'])
  })

  it('returns a single empty field for an empty line', () => {
    expect(parseCsvLine('', ',')).toEqual([''])
  })

  it('preserves empty fields between delimiters', () => {
    expect(parseCsvLine('a,,c', ',')).toEqual(['a', '', 'c'])
  })
})

describe('csvHandler — dedupe regression via public API', () => {
  const te = (s: string) => new TextEncoder().encode(s)

  it('reads a quoted csv with escaped quotes into a markdown table', async () => {
    const result = await csvHandler.read(te('name,note\nalice,"say ""hi"""\n'), 'data/x.csv')
    expect(result.content).toContain('| name | note |')
    expect(result.content).toContain('say "hi"')
  })

  it('detects semicolon-delimited input', async () => {
    const result = await csvHandler.read(te('a;b\n1;2\n'), 'data/x.csv')
    expect(result.content).toContain('| a | b |')
    expect(result.content).toContain('| 1 | 2 |')
  })

  it('joins multiline quoted fields across lines', async () => {
    const result = await csvHandler.read(te('a,b\n"line1\nline2",x\n'), 'data/x.csv')
    expect(result.content).toContain('line1')
    expect(result.content).toContain('line2')
  })
})
