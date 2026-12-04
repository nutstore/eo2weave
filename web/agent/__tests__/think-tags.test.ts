import { describe, expect, it } from 'vitest'
import { parseThinkTags } from '@/agent/think-tags'
import { createAssistantMessage } from '@/agent/message-types'

describe('think tags', () => {
  it('extracts closed <think> blocks', () => {
    const parsed = parseThinkTags('Before<think>hidden reasoning</think>After')
    expect(parsed.hasThinkTag).toBe(true)
    expect(parsed.reasoning).toBe('hidden reasoning')
    expect(parsed.content).toBe('BeforeAfter')
  })

  it('extracts dangling <think> tail as reasoning', () => {
    const parsed = parseThinkTags('Answer<think>streaming reasoning...')
    expect(parsed.hasThinkTag).toBe(true)
    expect(parsed.reasoning).toBe('streaming reasoning...')
    expect(parsed.content).toBe('Answer')
  })

  it('extracts closed <thinking> blocks', () => {
    const parsed = parseThinkTags('Before<thinking>hidden reasoning</thinking>After')
    expect(parsed.hasThinkTag).toBe(true)
    expect(parsed.reasoning).toBe('hidden reasoning')
    expect(parsed.content).toBe('BeforeAfter')
  })

  it('extracts dangling <thinking> tail as reasoning', () => {
    const parsed = parseThinkTags('Answer<thinking>streaming reasoning...')
    expect(parsed.hasThinkTag).toBe(true)
    expect(parsed.reasoning).toBe('streaming reasoning...')
    expect(parsed.content).toBe('Answer')
  })

  it('normalizes assistant message by moving think content into reasoning', () => {
    const message = createAssistantMessage('A<think>B</think>C', undefined, undefined, null)
    expect(message.content).toBe('AC')
    expect(message.reasoning).toBe('B')
  })

  it('keeps explicit reasoning and strips think tags from content', () => {
    const message = createAssistantMessage('Visible<think>Inline</think>', undefined, undefined, 'Explicit')
    expect(message.content).toBe('Visible')
    expect(message.reasoning).toBe('Explicit')
  })
  it('keeps a literal <think> inside an inline code span as content (regression)', () => {
    // The model explaining this parser prints the tag inside backticks; the
    // old scanner swallowed everything after it into "reasoning".
    const text = '响应处理不剥 `<think>` 标签（教训已记录），所以 minimax/qwen 每次都空返回。'
    const parsed = parseThinkTags(text)
    expect(parsed.hasThinkTag).toBe(false)
    expect(parsed.content).toBe(text)
    expect(parsed.reasoning).toBe('')
  })

  it('keeps literal tags inside a fenced code block as content (regression)', () => {
    const text = '用法：\n```\nconst r = parseThinkTags("<think>real</think>")\n```\n如上。'
    const parsed = parseThinkTags(text)
    expect(parsed.hasThinkTag).toBe(false)
    expect(parsed.content).toContain('parseThinkTags("<think>real</think>")')
    expect(parsed.content).toContain('如上。')
    expect(parsed.reasoning).toBe('')
  })

  it('still extracts real think blocks outside code regions', () => {
    const parsed = parseThinkTags('A `<code>` B<think>R</think>C')
    expect(parsed.hasThinkTag).toBe(true)
    expect(parsed.reasoning).toBe('R')
    expect(parsed.content).toBe('A `<code>` BC')
  })

  it('extracts a real dangling tail even after an inline code span', () => {
    const parsed = parseThinkTags('Answer `<x>` <think>streaming reasoning...')
    expect(parsed.hasThinkTag).toBe(true)
    expect(parsed.reasoning).toBe('streaming reasoning...')
    expect(parsed.content).toBe('Answer `<x>`')
  })

  it('keeps literal tags inside a tilde-fenced code block as content (regression, PR #416)', () => {
    // maskCodeRegions only recognized backtick fences; a literal <think> in a
    // ~~~ fence was treated as a real opener and swallowed the rest of the
    // reply into reasoning.
    const text = '示例：\n~~~\nconst tag = "<think>literal</think>"\n~~~\n后续说明保留。'
    const parsed = parseThinkTags(text)
    expect(parsed.hasThinkTag).toBe(false)
    expect(parsed.content).toContain('const tag = "<think>literal</think>"')
    expect(parsed.content).toContain('后续说明保留。')
    expect(parsed.reasoning).toBe('')
  })

  it('restores masked code regions inside extracted reasoning (regression, PR #416)', () => {
    // A real think block quoting inline code must not leak raw STX/ETX
    // sentinels into the persisted reasoning.
    const parsed = parseThinkTags('<think>see `code` here</think>answer')
    expect(parsed.hasThinkTag).toBe(true)
    expect(parsed.reasoning).toBe('see `code` here')
    expect(parsed.reasoning).not.toMatch(/[\u0002\u0003]/)
    expect(parsed.content).toBe('answer')
  })

  it('restores fenced code inside reasoning without sentinel leakage (regression, PR #416)', () => {
    const parsed = parseThinkTags('<think>plan:\n```\nstep()\n```\ndone</think>OK')
    expect(parsed.hasThinkTag).toBe(true)
    expect(parsed.reasoning).toContain('step()')
    expect(parsed.reasoning).not.toMatch(/[\u0002\u0003]/)
  })

  it('keeps literal tags inside a multi-backtick code span as content (regression, PR #416)', () => {
    // Inline spans delimited by matching multi-backtick runs were not masked
    // (only single-backtick spans were), so the tag stayed visible to the
    // scanner and truncated the reply.
    const text = 'Use ``<think> tag`` carefully. 之后的内容也要保留。'
    const parsed = parseThinkTags(text)
    expect(parsed.hasThinkTag).toBe(false)
    expect(parsed.content).toBe(text)
    expect(parsed.reasoning).toBe('')
  })
})
