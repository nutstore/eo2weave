import { describe, expect, it } from 'vitest'

import { sanitizeCell, toMarkdownTable } from '../markdown-table'

describe('toMarkdownTable', () => {
  it('assembles header line, | --- | separator and data rows', () => {
    expect(
      toMarkdownTable(
        ['A', 'B'],
        [
          ['a1', 'b1'],
          ['a2', 'b2'],
        ]
      )
    ).toBe(['| A | B |', '| --- | --- |', '| a1 | b1 |', '| a2 | b2 |'].join('\n'))
  })

  it('pads rows shorter than the header with empty cells', () => {
    expect(toMarkdownTable(['A', 'B'], [['only-a']])).toBe(
      ['| A | B |', '| --- | --- |', '| only-a |  |'].join('\n')
    )
  })

  it('renders every cell of a row wider than the header with Col N placeholder headers', () => {
    expect(toMarkdownTable(['A', 'B'], [['a1', 'b1', 'c1', 'd1']])).toBe(
      ['| A | B | Col 3 | Col 4 |', '| --- | --- | --- | --- |', '| a1 | b1 | c1 | d1 |'].join('\n')
    )
  })

  it('pads short rows to the table width when another row is wider than the header', () => {
    expect(toMarkdownTable(['A', 'B'], [['a1', 'b1', 'c1'], ['a2']])).toBe(
      ['| A | B | Col 3 |', '| --- | --- | --- |', '| a1 | b1 | c1 |', '| a2 |  |  |'].join('\n')
    )
  })

  it('keeps the header width when all rows fit the header', () => {
    expect(toMarkdownTable(['A', 'B', 'C'], [['a1', 'b1']])).toBe(
      ['| A | B | C |', '| --- | --- | --- |', '| a1 | b1 |  |'].join('\n')
    )
  })
})

describe('sanitizeCell', () => {
  it('escapes pipes as │ so cell values cannot break columns', () => {
    expect(toMarkdownTable(['H'], [['a|b']])).toBe(['| H |', '| --- |', '| a│b |'].join('\n'))
  })

  it('renders newlines as spaces and strips carriage returns', () => {
    expect(toMarkdownTable(['H'], [['line1\nline2\r\nline3']])).toBe(
      ['| H |', '| --- |', '| line1 line2 line3 |'].join('\n')
    )
  })

  it('renders unknown-typed cells (null, undefined, number, boolean)', () => {
    expect(toMarkdownTable(['H1', 'H2', 'H3', 'H4'], [[null, undefined, 42, true]])).toBe(
      ['| H1 | H2 | H3 | H4 |', '| --- | --- | --- | --- |', '|  |  | 42 | true |'].join('\n')
    )
  })

  it('returns empty string for empty cell values', () => {
    expect(sanitizeCell('')).toBe('')
    expect(sanitizeCell(null)).toBe('')
    expect(sanitizeCell(undefined)).toBe('')
  })
})
