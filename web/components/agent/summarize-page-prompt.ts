/**
 * Summarize-page prompt builder.
 *
 * The "summarize page" button in the composer's context row sends one of these
 * prompts. Two decisions shape it:
 *
 * 1. The prompt does NOT carry the page text. `pageContext` only holds the
 *    title/url/selected text — never the body — so the agent has to call
 *    `page_text_content` itself. That keeps the message small, lets the agent
 *    retry or narrow the extraction when a page is awkward, and avoids a
 *    front-end truncation policy that would silently drop half an article.
 *
 * 2. Shape follows scope. With a selection the user has already drawn the
 *    boundary, so we summarize exactly that. Without one we ask for a compact
 *    structured digest rather than flowing prose: the side panel is narrow and
 *    a wall of text is worse than useless there.
 */

/** Output contract shared by both branches — keeps answers scannable. */
const OUTPUT_SHAPE = [
  'Format the answer as:',
  '1. One sentence stating what this page is about.',
  '2. 3-5 bullet points with the key information.',
  '3. A "key data" line only if the page contains concrete numbers, dates or names worth keeping.',
  '',
  'Keep it under 200 words. Write in the same language as the page content.',
  'Do not repeat the page title back as a heading, and do not add commentary about the page being summarized.',
].join('\n')

export interface SummarizePagePromptInput {
  /** Title of the page being summarized, if known. Used for orientation only. */
  pageTitle?: string | null
  /** Text the user had selected. When present, scope the summary to it. */
  selectedText?: string | null
}

/**
 * Build the prompt sent when the user clicks "summarize page".
 *
 * Selection wins over the whole page: a user who highlighted a paragraph wants
 * that paragraph explained, not a digest of everything around it.
 */
export function buildSummarizePagePrompt({
  pageTitle,
  selectedText,
}: SummarizePagePromptInput = {}): string {
  const title = typeof pageTitle === 'string' ? pageTitle.trim() : ''
  const selection = typeof selectedText === 'string' ? selectedText.trim() : ''

  if (selection) {
    return [
      'Summarize the text I selected on this page.',
      '',
      'The selected text is:',
      '"""',
      selection,
      '"""',
      '',
      OUTPUT_SHAPE,
    ].join('\n')
  }

  const lines = [
    title
      ? `Summarize the page I am looking at: "${title}".`
      : 'Summarize the page I am looking at.',
    '',
    'Use the page_text_content tool to read the page first — do not guess from the title.',
    '',
    OUTPUT_SHAPE,
  ]
  return lines.join('\n')
}
