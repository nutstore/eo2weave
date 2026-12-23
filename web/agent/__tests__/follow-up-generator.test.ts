import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createUserMessage, createAssistantMessage } from '@/agent/message-types'

const createLLMProviderMock = vi.hoisted(() => vi.fn())
const chatMock = vi.hoisted(() => vi.fn())

vi.mock('../llm/provider-factory', () => ({
  createLLMProvider: createLLMProviderMock,
}))

import {
  generateFollowUp,
  cleanSuggestionLine,
  FOLLOW_UP_SUGGESTION_COUNT,
} from '../follow-up-generator'

const baseConfig = {
  apiKey: 'test-key',
  providerType: 'glm' as const,
  baseUrl: 'https://api.example.com/v1',
  model: 'test-model',
}

describe('follow-up-generator', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    createLLMProviderMock.mockReturnValue({ chat: chatMock })
  })

  it('generates up to 3 chips from a multi-line response using the conversation model', async () => {
    chatMock.mockResolvedValue({
      choices: [{ message: { content: '继续写下一章\n解释一下这段代码\n换个更简单的说法' } }],
    })
    const suggestions = await generateFollowUp(
      [createUserMessage('Explain storage'), createAssistantMessage('Use SQLite')],
      baseConfig
    )
    expect(suggestions).toEqual(['继续写下一章', '解释一下这段代码', '换个更简单的说法'])
    // Same model the conversation ran on — no flash table
    expect(createLLMProviderMock).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'test-model', baseUrl: 'https://api.example.com/v1' })
    )
    // No maxTokens cap (reasoning models burn <think> tokens first)
    expect(chatMock.mock.calls[0][0]).not.toHaveProperty('maxTokens')
  })

  it('caps results at FOLLOW_UP_SUGGESTION_COUNT and dedupes', async () => {
    chatMock.mockResolvedValue({
      choices: [{ message: { content: 'A\nA\nB\nC\nD' } }],
    })
    const suggestions = await generateFollowUp(
      [createUserMessage('hi'), createAssistantMessage('hello')],
      baseConfig
    )
    expect(suggestions).toEqual(['A', 'B', 'C'])
    expect(suggestions.length).toBeLessThanOrEqual(FOLLOW_UP_SUGGESTION_COUNT)
  })

  it('strips think blocks, numbering and prefixes per line', () => {
    expect(cleanSuggestionLine('<think>reasoning</think>继续吗')).toBe('继续吗')
    expect(cleanSuggestionLine('<think>truncated open block that never closes')).toBe('')
    expect(cleanSuggestionLine('1. 解释一下')).toBe('解释一下')
    expect(cleanSuggestionLine('- 举个例子')).toBe('举个例子')
    expect(cleanSuggestionLine('Q: why?')).toBe('why')
    expect(cleanSuggestionLine('深入一点。')).toBe('深入一点')
  })

  it('strips <thinking> blocks per line too (regression, PR #416)', () => {
    expect(cleanSuggestionLine('<thinking>reasoning</thinking>继续吗')).toBe('继续吗')
    expect(cleanSuggestionLine('<thinking>open block that never closes')).toBe('')
  })

  it('drops a multiline think block from the full response before splitting (regression, PR #416)', async () => {
    // Per-line cleaning cannot remove a multiline block: each lone line
    // survives the unclosed-tail strip and reasoning leaked in as chips.
    chatMock.mockResolvedValue({
      choices: [
        {
          message: {
            content:
              '<think>\nLet me analyze the question.\nThe user asked about storage.\n</think>\n继续写下一章\n换个说法',
          },
        },
      ],
    })
    const suggestions = await generateFollowUp(
      [createUserMessage('hi'), createAssistantMessage('hello')],
      baseConfig
    )
    expect(suggestions).toEqual(['继续写下一章', '换个说法'])
    expect(suggestions.join('|')).not.toContain('Let me analyze')
    expect(suggestions.join('|')).not.toContain('storage')
  })

  it('drops a multiline <thinking> block before splitting (regression, PR #416)', async () => {
    chatMock.mockResolvedValue({
      choices: [
        {
          message: {
            content:
              '<thinking>\n多行推理第一行\n多行推理第二行\n</thinking>\n第一个建议\n第二个建议',
          },
        },
      ],
    })
    const suggestions = await generateFollowUp(
      [createUserMessage('hi'), createAssistantMessage('hello')],
      baseConfig
    )
    expect(suggestions).toEqual(['第一个建议', '第二个建议'])
    expect(suggestions.join('|')).not.toContain('多行推理')
  })

  it('uses real dialogue despite trailing internal records and unordered IDs', async () => {
    chatMock.mockResolvedValue({ choices: [{ message: { content: '继续' } }] })
    const question = { ...createUserMessage('Explain storage'), id: 'z-question' }
    const answer = { ...createAssistantMessage('Use SQLite'), id: 'a-answer' }
    const suggestions = await generateFollowUp(
      [
        question,
        { ...createUserMessage('private runtime state'), kind: 'context_update' },
        {
          ...createUserMessage('internal task'),
          delegationNote: { fromAgentId: 'a', task: 'task' },
        },
        {
          ...createUserMessage('image payload'),
          readImageHandoff: { path: '/x.png', mimeType: 'image/png', ocrStatus: 'done' },
        },
        answer,
        { ...createAssistantMessage('private changes'), kind: 'run_changes' },
        { ...createUserMessage('private memory'), kind: 'context_summary' },
        { ...createUserMessage('private final state'), kind: 'context_update' },
      ],
      baseConfig
    )
    expect(suggestions).toEqual(['继续'])
    const request = chatMock.mock.calls[0][0]
    expect(request.messages.slice(0, 2)).toEqual([
      { role: 'user', content: 'Explain storage' },
      { role: 'assistant', content: 'Use SQLite' },
    ])
    expect(JSON.stringify(request)).not.toContain('private')
    expect(JSON.stringify(request)).not.toContain('internal task')
    expect(JSON.stringify(request)).not.toContain('image payload')
  })

  it('does not invent user intent from synthetic input alone', async () => {
    expect(
      await generateFollowUp(
        [
          { ...createUserMessage('state'), kind: 'context_update' },
          createAssistantMessage('answer'),
        ],
        baseConfig
      )
    ).toEqual([])
    expect(createLLMProviderMock).not.toHaveBeenCalled()
  })

  it('returns [] when the provider call fails (decorative, never throws)', async () => {
    chatMock.mockRejectedValue(new Error('boom'))
    expect(
      await generateFollowUp([createUserMessage('hi'), createAssistantMessage('hello')], baseConfig)
    ).toEqual([])
  })
})
