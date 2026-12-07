import { describe, it, expect } from 'vitest'
import { buildSummarizePagePrompt } from '../summarize-page-prompt'

describe('buildSummarizePagePrompt', () => {
  it('names the page and asks the agent to read it with the page tool', () => {
    const prompt = buildSummarizePagePrompt({ pageTitle: '发布前准备' })

    expect(prompt).toContain('发布前准备')
    expect(prompt).toContain('page_text_content')
    // The body must not be inlined — the agent fetches it.
    expect(prompt).toContain('do not guess from the title')
  })

  it('still works without a title', () => {
    const prompt = buildSummarizePagePrompt({})

    expect(prompt).toContain('Summarize the page I am looking at')
    expect(prompt).toContain('page_text_content')
    expect(prompt).not.toContain('""')
  })

  it('scopes to the selection and skips the page tool when text is selected', () => {
    const prompt = buildSummarizePagePrompt({
      pageTitle: '发布前准备',
      selectedText: '这一段是重点。',
    })

    expect(prompt).toContain('这一段是重点。')
    expect(prompt).toContain('text I selected')
    // A selection is already in hand — no need to spend a tool call.
    expect(prompt).not.toContain('page_text_content')
  })

  it('treats whitespace-only input as absent', () => {
    const prompt = buildSummarizePagePrompt({
      pageTitle: '   ',
      selectedText: '   \n  ',
    })

    expect(prompt).toContain('Summarize the page I am looking at.')
    expect(prompt).toContain('page_text_content')
    expect(prompt).not.toContain('text I selected')
  })

  it('carries the shared output contract in both branches', () => {
    const whole = buildSummarizePagePrompt({ pageTitle: 'A' })
    const selection = buildSummarizePagePrompt({ selectedText: 'B' })

    for (const prompt of [whole, selection]) {
      expect(prompt).toContain('3-5 bullet points')
      expect(prompt).toContain('under 200 words')
      // Language follows the page, not the UI locale.
      expect(prompt).toContain('same language as the page content')
    }
  })
})
