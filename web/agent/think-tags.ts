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

/**
 * Private-use stand-ins for literal STX/ETX found in the source text.
 * Unassigned BMP private-use code points, so assistant output cannot contain
 * them and no collision is possible.
 */
const LITERAL_STX = '\uE002'
const LITERAL_ETX = '\uE003'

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
 * Literal sentinels in the source are ESCAPED first (see `escapeSentinels`).
 * Assistant output is arbitrary text: a model explaining this parser, or any
 * content carrying raw STX/ETX, can contain a sequence that looks exactly like
 * a generated token. Without escaping, `restoreCodeRegions` would treat it as
 * one and either substitute an unrelated masked span or, when the index is out
 * of range, delete it outright — silent content corruption.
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

  // Literal STX/ETX in the source must not be mistaken for generated tokens.
  // Swap them for private-use placeholders before masking, and put them back
  // after restoring. U+E002/U+E003 are unassigned in the BMP private-use area,
  // so no real assistant text can collide with them.
  const escaped = source.split(STX).join(LITERAL_STX).split(ETX).join(LITERAL_ETX)

  const lines = escaped.split('\n')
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
      if (
        fenceClose &&
        fenceClose[1][0] === fenceMarker[0] &&
        fenceClose[1].length >= fenceMarker.length
      ) {
        fenceMarker = null
        maskedLines.push(line)
        continue
      }
      const token = `${STX}${tokens.length}${ETX}`
      tokens.push(line)
      maskedLines.push(token)
      continue
    }
    maskedLines.push(
      line.replace(/(`+)[^`\n]*\1/g, (span) => {
        const token = `${STX}${tokens.length}${ETX}`
        tokens.push(span)
        return token
      })
    )
  }
  return { masked: maskedLines.join('\n'), tokens }
}

function restoreCodeRegions(text: string, tokens: string[]): string {
  // Restore generated tokens first, then unescape the literal sentinels that
  // `maskCodeRegions` swapped out. Order matters: unescaping first would turn
  // placeholders back into STX/ETX and make them indistinguishable from real
  // tokens again.
  //
  // \u0002 / \u0003 here are the generated token delimiters, not stray control
  // characters: `maskCodeRegions` writes `\u0002<index>\u0003` in place of each
  // code span and this call swaps them back. `no-control-regex` cannot know
  // that.
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/\u0002(\d+)\u0003/g, (_m, i) => tokens[Number(i)] ?? '')
      .split(LITERAL_STX)
      .join('\u0002')
      .split(LITERAL_ETX)
      .join('\u0003')
  )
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
    content: restoreCodeRegions(joined, tokens)
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    // Reasoning may quote code too (a real think block discussing a code
    // span): restore its masked regions so persisted reasoning never leaks
    // raw control-character sentinels into the UI.
    reasoning: restoreCodeRegions(reasoningParts.join('\n\n'), tokens)
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    hasThinkTag,
  }
}
