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
 * Fence handling: a line that STARTS with ``` (optionally indented up to 3
 * spaces) toggles fence state until the next such line or EOF.
 */
function maskCodeRegions(source: string): { masked: string; tokens: string[] } {
  const tokens: string[] = []
  const STX = '\u0002'
  const ETX = '\u0003'

  const lines = source.split('\n')
  let inFence = false
  const maskedLines: string[] = []
  for (const line of lines) {
    if (!inFence && /^[ \t]{0,3}```/.test(line)) {
      inFence = true
      maskedLines.push(line)
      continue
    }
    if (inFence) {
      // Fence CONTENT lines must be masked too — the scanner below keys on
      // "<" anywhere in the masked string, so a literal tag inside the fence
      // would still be seen unless the whole line becomes a sentinel.
      if (/^[ \t]{0,3}```/.test(line)) {
        inFence = false
        maskedLines.push(line)
        continue
      }
      const token = `${STX}${tokens.length}${ETX}`
      tokens.push(line)
      maskedLines.push(token)
      continue
    }
    maskedLines.push(line.replace(/`[^`\n]*`/g, (span) => {
      const token = `${STX}${tokens.length}${ETX}`
      tokens.push(span)
      return token
    }))
  }
  return { masked: maskedLines.join('\n'), tokens }
}

function restoreCodeRegions(text: string, tokens: string[]): string {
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
    reasoning: reasoningParts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim(),
    hasThinkTag,
  }
}
