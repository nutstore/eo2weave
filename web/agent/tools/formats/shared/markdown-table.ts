/**
 * Shared Markdown-table builder for tabular format handlers (CSV, XLSX, ...).
 *
 * Escaping rules (must stay identical for every caller):
 *   - pipes (`|`) in cell values → `│` so they cannot break table columns
 *   - newlines → space
 *   - carriage returns stripped
 *
 * Column layout: headers are padded to the widest row (and short rows padded
 * to the table width) with `Col N` placeholders, so trailing cell values are
 * never dropped when a data row is wider than the header row.
 */

/** Sanitize a single cell value for Markdown table display */
export function sanitizeCell(v: unknown): string {
  if (v === null || v === undefined) return ''
  return String(v).replace(/\|/g, '│').replace(/\n/g, ' ').replace(/\r/g, '')
}

/** Convert headers + rows into a Markdown table string */
export function toMarkdownTable(headers: string[], rows: unknown[][]): string {
  const width = rows.reduce((max, row) => Math.max(max, row.length), headers.length)
  const cols = Array.from({ length: width }, (_, i) => headers[i] ?? `Col ${i + 1}`)
  const headerLine = '| ' + cols.map(sanitizeCell).join(' | ') + ' |'
  const separatorLine = '| ' + cols.map(() => '---').join(' | ') + ' |'
  const dataLines = rows.map(
    (row) => '| ' + cols.map((_, i) => sanitizeCell(row[i] ?? '')).join(' | ') + ' |'
  )
  return [headerLine, separatorLine, ...dataLines].join('\n')
}
