/**
 * Parse assistant text payloads that inline reasoning inside
 * <think>...</think> or <thinking>...</thinking>.
 * Some providers return these tags in normal content instead of a dedicated
 * reasoning channel.
 */

const THINK_TAG_PAIRS = [
  { open: '<think>', close: '</think>' },
  { open: '<thinking>', close: '</thinking>' },
] as const

export interface ThinkTagParseResult {
  content: string
  reasoning: string
  hasThinkTag: boolean
}

/**
 * Mask code regions so a LITERAL "<think>" the model prints inside a code
 * span/fence (e.g. explaining this very parser) is not mistaken for a real
 * reasoning opener. Swapping code spans with sentinels is safe because the
 * sentinel contains characters ("<" is the only one the scanner below keys
 * on) that cannot survive the mask round-trip — we restore by split/join on
 * the exact sentinel token afterwards.
 *
 * Fence handling: a line that STARTS with a fence marker (``` or ~~~,
 * optionally indented up to 3 spaces) toggles fence state until the next
 * such line or EOF. CommonMark requires the closing fence to be at least as
 * long as the opener; we accept the simpler same-length marker toggling,
 * which covers every realistic model output.
 *
 * Inline code spans: matching backtick runs of any length (` or ``) are
 * masked, so a literal think tag inside a multi-backtick span stays literal.
 */
function maskCodeRegions(source: string): { masked: string; tokens: string[] } {
  const tokens: string[] = []
  const STX = '\u0002'
  const ETX = '\u0003'

  const lines = source.split('\n')
  let fenceMarker: string | null = null
  const maskedLines: string[] = []
  for (const line of lines) {
    const fenceOpen = line.match(/^[ \t]{0,3}(```+|~~~+)/)
    if (!fenceMarker && fenceOpen) {
      fenceMarker = fenceOpen[1]
      maskedLines.push(line)
      continue
    }
    if (fenceMarker) {
      // Fence CONTENT lines must be masked too — the scanner below keys on
      // "<" anywhere in the masked string, so a literal tag inside the fence
      // would still be seen unless the whole line becomes a sentinel.
      const fenceClose = line.match(/^[ \t]{0,3}(```+|~~~+)/)
      if (fenceClose && fenceClose[1][0] === fenceMarker[0] && fenceClose[1].length >= fenceMarker.length) {
        fenceMarker = null
        maskedLines.push(line)
        continue
      }
      const token = `${STX}${tokens.length}${ETX}`
      tokens.push(line)
      maskedLines.push(token)
      continue
    }
    maskedLines.push(line.replace(/(`+)[^`\n]*\1/g, (span) => {
      const token = `${STX}${tokens.length}${ETX}`
      tokens.push(span)
      return token
    }))
  }
  return { masked: maskedLines.join('\n'), tokens }
}

function restoreCodeRegions(text: string, tokens: string[]): string {
  // \u0002 / \u0003 are deliberate sentinels, not stray control characters:
  // `maskCodeRegions` replaces each code span with `\u0002<index>\u0003` so the
  // surrounding prose can be processed without touching code, and this call
  // swaps them back. They are the STX/ETX pair precisely because they cannot
  // appear in user prose. `no-control-regex` cannot know that.
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u0002(\d+)\u0003/g, (_m, i) => tokens[Number(i)] ?? '')
}

/**
 * Extract think blocks from text.
 * - Closed blocks are extracted to reasoning.
 * - Dangling open block (without close tag yet) is treated as reasoning tail.
 * - Think tags INSIDE code spans/fences are literal text and stay in content.
 */
export function parseThinkTags(text: string): ThinkTagParseResult {
  if (!text) {
    return { content: '', reasoning: '', hasThinkTag: false }
  }

  const source = String(text)
  const { masked, tokens } = maskCodeRegions(source)
  const lower = masked.toLowerCase()

  const visibleParts: string[] = []
  const reasoningParts: string[] = []
  let hasThinkTag = false
  let cursor = 0

  while (cursor < masked.length) {
    let foundOpenIndex = -1
    let foundCloseTag = ''
    let foundOpenTagLength = 0

    for (const pair of THINK_TAG_PAIRS) {
      const idx = lower.indexOf(pair.open, cursor)
      if (idx === -1) continue
      if (foundOpenIndex === -1 || idx < foundOpenIndex) {
        foundOpenIndex = idx
        foundCloseTag = pair.close
        foundOpenTagLength = pair.open.length
      }
    }

    if (foundOpenIndex === -1) {
      visibleParts.push(masked.slice(cursor))
      break
    }

    hasThinkTag = true
    visibleParts.push(masked.slice(cursor, foundOpenIndex))
    const reasoningStart = foundOpenIndex + foundOpenTagLength
    const closeIndex = lower.indexOf(foundCloseTag, reasoningStart)

    if (closeIndex === -1) {
      reasoningParts.push(masked.slice(reasoningStart))
      cursor = masked.length
      break
    }

    reasoningParts.push(masked.slice(reasoningStart, closeIndex))
    cursor = closeIndex + foundCloseTag.length
  }

  const joined = visibleParts.join('')
  return {
    content: restoreCodeRegions(joined, tokens).replace(/\n{3,}/g, '\n\n').trim(),
    // Reasoning may quote code too (a real think block discussing a code
    // span): restore its masked regions so persisted reasoning never leaks
    // raw control-character sentinels into the UI.
    reasoning: restoreCodeRegions(reasoningParts.join('\n\n'), tokens).replace(/\n{3,}/g, '\n\n').trim(),
    hasThinkTag,
  }
}
