/**
 * Shared CSV line-level parsing helpers.
 *
 * Used by both the format handler (`handler.ts`, markdown extraction for the
 * AI read tool) and the preview fallback table (`Preview.tsx`).
 */

/**
 * Auto-detect CSV delimiter by checking the first line for common delimiters.
 * Priority: comma > tab > semicolon > pipe
 */
export function detectDelimiter(firstLine: string): string {
  const candidates = [
    { char: ',', count: 0 },
    { char: '\t', count: 0 },
    { char: ';', count: 0 },
    { char: '|', count: 0 },
  ]

  // Count occurrences outside of quoted fields
  let inQuotes = false
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i]
    if (ch === '"') {
      if (inQuotes && i + 1 < firstLine.length && firstLine[i + 1] === '"') {
        i++ // skip escaped quote
      } else {
        inQuotes = !inQuotes
      }
      continue
    }
    if (!inQuotes) {
      for (const c of candidates) {
        if (ch === c.char) c.count++
      }
    }
  }

  // Pick delimiter with highest count (at least 1 occurrence)
  const sorted = candidates.filter((c) => c.count > 0).sort((a, b) => b.count - a.count)
  return sorted.length > 0 ? sorted[0].char : ','
}

/**
 * Parse a single CSV line, respecting quoted fields.
 * Handles:
 *   - "field with ""escaped"" quotes"
 *   - "field with
 * newline" (multiline quoted fields)
 *
 * Returns `null` when the line ends inside an open quoted field (multiline
 * field — the caller should join continuation lines and re-parse).
 */
export function parseCsvLine(line: string, delimiter: string): string[] | null {
  const fields: string[] = []
  let i = 0
  let current = ''
  let inQuotes = false

  while (i < line.length) {
    const ch = line[i]

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"'
          i += 2
        } else {
          inQuotes = false
          i++
        }
      } else {
        current += ch
        i++
      }
    } else {
      if (ch === '"') {
        inQuotes = true
        i++
      } else if (ch === delimiter) {
        fields.push(current)
        current = ''
        i++
      } else if (ch === '\r') {
        i++ // skip CR
      } else if (ch === '\n') {
        break
      } else {
        current += ch
        i++
      }
    }
  }

  // Push last field
  fields.push(current)

  // If we ended in an open quote, signal that this is a partial line (multiline field)
  if (inQuotes) return null

  return fields
}
