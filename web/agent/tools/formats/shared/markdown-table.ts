/**
 * Shared Markdown-table builder for tabular format handlers (CSV, XLSX, ...).
 *
 * Escaping rules (must stay identical for every caller):
 *   - pipes (`|`) in cell values → `│` so they cannot break table columns
 *   - newlines → space
 *   - carriage returns stripped
 */

/** Sanitize a single cell value for Markdown table display */
export function sanitizeCell(v: unknown): string {
  if (v === null || v === undefined) return ''
  return String(v).replace(/\|/g, '│').replace(/\n/g, ' ').replace(/\r/g, '')
}

/** Convert headers + rows into a Markdown table string */
export function toMarkdownTable(headers: string[], rows: unknown[][]): string {
  const headerLine = '| ' + headers.map(sanitizeCell).join(' | ') + ' |'
  const separatorLine = '| ' + headers.map(() => '---').join(' | ') + ' |'
  const dataLines = rows.map(
    (row) => '| ' + headers.map((_, i) => sanitizeCell(row[i] ?? '')).join(' | ') + ' |'
  )
  return [headerLine, separatorLine, ...dataLines].join('\n')
}
