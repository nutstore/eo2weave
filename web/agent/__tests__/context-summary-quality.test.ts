import { describe, expect, it, vi } from 'vitest'
import { generateContextSummaryWithLLM } from '../loop/context-summary'
import type { ChatCompletionRequest } from '../llm/llm-provider'
import type { Message } from '../message-types'
import {
  internalToPiMessages,
  materializeProviderHistory,
  piToInternalMessage,
} from '../loop/message-mappers'

const response = (finish_reason = 'stop', content = 'checkpoint') => ({
  choices: [{ message: { content }, finish_reason }],
})
/** Reject the way a provider does once a request exceeds the given byte budget. */
const budgetedChat = (maxBytes: number) =>
  vi.fn(async (request: ChatCompletionRequest) => {
    if (JSON.stringify(request.messages).length > maxBytes)
      throw new Error(
        "400 This model's maximum context length is exceeded (context_length_exceeded)"
      )
    return response()
  })
const source: Message[] = [
  { id: 'user-id', role: 'user', content: 'x'.repeat(1800) + ' FINAL_CONSTRAINT', timestamp: 1 },
  {
    id: 'call-id',
    role: 'assistant',
    content: null,
    toolCalls: [
      {
        id: 'tool-id',
        type: 'function',
        function: { name: 'read', arguments: '{"path":"specific-path","id":"argument-id"}' },
      },
    ],
    timestamp: 2,
  },
  {
    id: 'result-id',
    role: 'tool',
    name: 'read',
    toolCallId: 'tool-id',
    content: 'all results',
    timestamp: 3,
  },
]
describe('typed context summarizer', () => {
  it.each(['aborted', 'error'] as const)(
    'uses normal provider ownership and pairing for a canonical %s turn',
    async (kind) => {
      const model = {
        api: 'openai-completions',
        provider: 'openai',
        id: 'test',
        input: ['text', 'image'],
      } as never
      const rawArguments = '{ "path" : "precise/path.txt", "id": "argument-id" }'
      const canonical: Message[] = [
        {
          id: 'task',
          role: 'user',
          content: 'Continue from the screenshot',
          timestamp: 1,
          assets: [
            {
              name: 'reference.png',
              mimeType: 'image/png',
              size: 10,
              ocrBase64: 'UPLOADED_PIXELS',
            },
          ] as never,
          pageContext: { title: 'Source page', selectedText: 'EXACT_SELECTED_REQUIREMENT' },
        },
        {
          id: 'failed',
          role: 'assistant',
          kind,
          content: 'partial work',
          timestamp: 2,
          toolCalls: [
            { id: 'failed-read', type: 'function', function: { name: 'read', arguments: '{}' } },
          ],
        },
        {
          id: 'failed-result',
          role: 'tool',
          toolCallId: 'failed-read',
          name: 'read',
          content: '{"status":"interrupted"}',
          timestamp: 3,
        },
        {
          id: 'valid',
          role: 'assistant',
          content: 'Read evidence',
          timestamp: 4,
          toolCalls: [
            {
              id: 'valid-read',
              type: 'function',
              function: { name: 'read', arguments: rawArguments },
            },
          ],
        },
        {
          id: 'evidence-result',
          role: 'tool',
          toolCallId: 'valid-read',
          name: 'read',
          content: 'Verified file evidence',
          timestamp: 5,
        },
        {
          id: 'generated',
          role: 'assistant',
          content: null,
          timestamp: 6,
          images: [{ mimeType: 'image/png', data: 'GENERATED_PIXELS' }],
        },
      ]
      const original = structuredClone(canonical)
      const normal = internalToPiMessages(canonical, model, 'Memory:')
      const expectedSources = normal.map(piToInternalMessage)
      const materialized = materializeProviderHistory(canonical, model, 'Memory:')
      const chat = vi.fn(async (_request: ChatCompletionRequest) => response())
      await generateContextSummaryWithLLM({
        provider: { chat, maxContextTokens: 50000, getModel: () => model } as never,
        droppedContent: '',
        messages: canonical,
        maxSummaryTokens: 1000,
        compressedMemoryPrefix: 'Memory:',
      })
      const request = chat.mock.calls[0][0]

      expect(materialized.map((message) => message.id)).toEqual(
        expectedSources.map((message) => message!.id)
      )
      expect(
        materialized.find((message) => message.id === 'valid')?.toolCalls?.[0].function.arguments
      ).toBe(rawArguments)
      const replay = request.messages.slice(1, -1)
      expect(
        replay.filter((message) => message.role === 'tool').map((message) => message.tool_call_id)
      ).toEqual(
        normal
          .filter((message) => message.role === 'toolResult')
          .map((message) => message.toolCallId)
      )
      const callIndex = replay.findIndex((message) =>
        message.tool_calls?.some((call) => call.id === 'valid-read')
      )
      expect(replay[callIndex + 1]).toMatchObject({
        role: 'tool',
        tool_call_id: 'valid-read',
        content: 'Verified file evidence',
      })
      expect(replay[callIndex].tool_calls?.[0].function.arguments).toBe(rawArguments)
      expect(JSON.stringify(replay)).not.toContain('failed-read')
      expect(JSON.stringify(request.messages)).toContain('UPLOADED_PIXELS')
      expect(JSON.stringify(request.messages)).toContain('GENERATED_PIXELS')
      expect(JSON.stringify(request.messages)).toContain('EXACT_SELECTED_REQUIREMENT')
      expect(request.messages.at(-1)?.content).toContain('evidence-result')
      expect(canonical).toEqual(original)
    }
  )

  it('replays uploaded and generated image pixels and captured page context', async () => {
    const chat = vi.fn(async (_request: ChatCompletionRequest) => response())
    const images: Message[] = [
      {
        id: 'uploaded',
        role: 'user',
        content: 'Match the screenshot',
        timestamp: 1,
        assets: [
          { name: 'reference.png', mimeType: 'image/png', size: 10, ocrBase64: 'UPLOADED_PIXELS' },
        ] as never,
        pageContextDelivery: 'journal',
        pageContext: { title: 'Source page', selectedText: 'EXACT_SELECTED_REQUIREMENT' },
      },
      {
        id: 'generated',
        role: 'assistant',
        content: null,
        timestamp: 2,
        images: [{ mimeType: 'image/png', data: 'GENERATED_PIXELS' }],
      },
    ]
    await generateContextSummaryWithLLM({
      provider: {
        chat,
        maxContextTokens: 50000,
        getModel: () => ({ input: ['text', 'image'] }),
      } as never,
      droppedContent: '',
      messages: images,
      maxSummaryTokens: 1000,
      compressedMemoryPrefix: 'Memory:',
    })
    const request = chat.mock.calls[0][0]
    expect(JSON.stringify(request.messages)).toContain('UPLOADED_PIXELS')
    expect(JSON.stringify(request.messages)).toContain('GENERATED_PIXELS')
    expect(JSON.stringify(request.messages)).toContain('EXACT_SELECTED_REQUIREMENT')
  })

  it('slices an oversized image-bearing message after a real overflow', async () => {
    const requests: ChatCompletionRequest[] = []
    const chat = vi.fn(async (request: ChatCompletionRequest) => {
      if (JSON.stringify(request.messages).length > 20000)
        throw new Error(
          "400 This model's maximum context length is exceeded (context_length_exceeded)"
        )
      requests.push(request)
      return response()
    })
    const result = await generateContextSummaryWithLLM({
      provider: {
        chat,
        maxContextTokens: 10000,
        getModel: () => ({ input: ['text', 'image'] }),
      } as never,
      droppedContent: '',
      messages: [
        {
          id: 'image',
          role: 'user',
          timestamp: 1,
          content: 'x'.repeat(40000),
          contentParts: [
            { type: 'text', text: 'x'.repeat(40000) },
            { type: 'image', data: 'VISUAL_CONSTRAINT', mimeType: 'image/png' },
          ],
        },
      ],
      maxSummaryTokens: 1000,
      compressedMemoryPrefix: 'Memory:',
    })

    expect(result.summary).toBe('checkpoint')
    expect(requests.length).toBeGreaterThan(1)
    const payloads = requests.map((request) => JSON.stringify(request.messages))
    const imagePayloads = payloads.filter((payload) => payload.includes('VISUAL_CONSTRAINT'))
    // The pixel is replayed exactly once, as a labelled continuation of its source message.
    expect(imagePayloads).toHaveLength(1)
    expect(imagePayloads[0]).toContain('Continuation')
    expect(payloads.join('')).toContain('x'.repeat(1000))
  })

  it('refuses when a single image part alone cannot fit the window', async () => {
    const chat = vi.fn(async (_request: ChatCompletionRequest) => {
      throw new Error(
        "400 This model's maximum context length is exceeded (context_length_exceeded)"
      )
    })
    await expect(
      generateContextSummaryWithLLM({
        provider: {
          chat,
          maxContextTokens: 10000,
          getModel: () => ({ input: ['text', 'image'] }),
        } as never,
        droppedContent: '',
        messages: [
          {
            id: 'image',
            role: 'user',
            timestamp: 1,
            content: '',
            contentParts: [{ type: 'image', data: 'VISUAL_CONSTRAINT', mimeType: 'image/png' }],
          },
        ],
        maxSummaryTokens: 1000,
        compressedMemoryPrefix: 'Memory:',
      })
    ).rejects.toThrow(/image/i)
    expect(chat).toHaveBeenCalledTimes(1)
  })

  it('does not split on failures that are not window rejections', async () => {
    const chat = vi.fn(async (_request: ChatCompletionRequest) => {
      throw new Error('401 invalid api key')
    })
    await expect(
      generateContextSummaryWithLLM({
        provider: { chat, maxContextTokens: 10000 } as never,
        droppedContent: '',
        messages: source,
        maxSummaryTokens: 1000,
        compressedMemoryPrefix: 'Memory:',
      })
    ).rejects.toThrow(/401/)
    expect(chat).toHaveBeenCalledTimes(1)
  })

  it('halves image-bearing history by message groups after a real overflow', async () => {
    const chat = budgetedChat(6000)
    const messages: Message[] = [
      {
        id: 'first',
        role: 'user',
        timestamp: 1,
        content: 'A'.repeat(3000),
        contentParts: [
          { type: 'text', text: 'A'.repeat(3000) },
          { type: 'image', data: 'PIXELS_A', mimeType: 'image/png' },
        ],
      },
      {
        id: 'second',
        role: 'user',
        timestamp: 2,
        content: 'B'.repeat(3000),
        contentParts: [
          { type: 'text', text: 'B'.repeat(3000) },
          { type: 'image', data: 'PIXELS_B', mimeType: 'image/png' },
        ],
      },
    ]
    const result = await generateContextSummaryWithLLM({
      provider: {
        chat,
        maxContextTokens: 10000,
        getModel: () => ({ input: ['text', 'image'] }),
      } as never,
      droppedContent: '',
      messages,
      maxSummaryTokens: 1000,
      compressedMemoryPrefix: 'Memory:',
    })

    expect(result.summary).toBe('checkpoint')
    const payloads = chat.mock.calls.map((call) =>
      JSON.stringify((call[0] as unknown as ChatCompletionRequest).messages)
    )
    expect(
      payloads.filter((payload) => payload.includes('PIXELS_A') && !payload.includes('PIXELS_B'))
    ).toHaveLength(1)
    expect(
      payloads.filter((payload) => payload.includes('PIXELS_B') && !payload.includes('PIXELS_A'))
    ).toHaveLength(1)
  })

  it('replays original roles and tool payloads plus current instructions with tools disabled', async () => {
    const chat = vi.fn(async (_request: ChatCompletionRequest) => response())
    await generateContextSummaryWithLLM({
      provider: { chat, maxContextTokens: 10000 } as never,
      droppedContent: '',
      messages: source,
      maxSummaryTokens: 1000,
      compressedMemoryPrefix: 'Memory:',
      systemPrompt: 'current rules',
      tools: [
        {
          type: 'function',
          function: {
            name: 'read',
            description: 'read',
            parameters: { type: 'object', properties: {} },
          },
        },
      ],
    } as never)
    const request = chat.mock.calls[0]![0] as unknown as ChatCompletionRequest
    expect(request.messages[0]).toEqual({ role: 'system', content: 'current rules' })
    expect(request.messages.at(-1)?.content).toContain('user-id')
    expect(request.messages.at(-1)?.content).toContain('result-id')
    expect(request.messages.at(-1)?.content).toContain('read_conversation_history')
    expect(request.messages.at(-1)?.content).toContain('structured checkpoint')
    expect(request.messages).toContainEqual(
      expect.objectContaining({
        role: 'user',
        content: expect.stringContaining('FINAL_CONSTRAINT'),
      })
    )
    expect(request.messages).toContainEqual(
      expect.objectContaining({
        role: 'assistant',
        tool_calls: [
          expect.objectContaining({
            id: 'tool-id',
            function: expect.objectContaining({
              arguments: expect.stringContaining('argument-id'),
            }),
          }),
        ],
      })
    )
    expect(request.messages).toContainEqual(
      expect.objectContaining({ role: 'tool', tool_call_id: 'tool-id', content: 'all results' })
    )
    expect(request.toolChoice).toBe('none')
    expect(request.messages.at(-1)?.content).toContain(
      'Summarize the following dropped conversation context'
    )
  })
  it('honors the model output limit when choosing the auxiliary completion budget', async () => {
    const chat = vi.fn(async (_request: ChatCompletionRequest) => response())
    await generateContextSummaryWithLLM({
      provider: { chat, maxContextTokens: 10000, getModel: () => ({ maxTokens: 128 }) } as never,
      droppedContent: 'history',
      maxSummaryTokens: 1000,
      compressedMemoryPrefix: 'Memory:',
    })
    expect(chat.mock.calls[0][0].maxTokens).toBe(128)
  })
  it('accepts non-empty output stopped by the token limit', async () => {
    const result = await generateContextSummaryWithLLM({
      provider: {
        chat: async () => response('length', 'partial checkpoint'),
        maxContextTokens: 10000,
      } as never,
      droppedContent: 'history',
      maxSummaryTokens: 1000,
      compressedMemoryPrefix: 'Memory:',
    })
    expect(result).toEqual({ summary: 'partial checkpoint', mode: 'llm' })
  })
  it('rejects empty or failed output even if it stopped at the token limit', async () => {
    for (const [reason, content] of [
      ['length', ''],
      ['error', 'partial checkpoint'],
    ] as const) {
      await expect(
        generateContextSummaryWithLLM({
          provider: {
            chat: async () => response(reason, content),
            maxContextTokens: 10000,
          } as never,
          droppedContent: 'history',
          maxSummaryTokens: 1000,
          compressedMemoryPrefix: 'Memory:',
        })
      ).rejects.toThrow()
    }
  })
  it('uses the model output limit without a separate 20% context cap when the request fits', async () => {
    const chat = vi.fn(async (_request: ChatCompletionRequest) => response())
    await generateContextSummaryWithLLM({
      provider: { chat, maxContextTokens: 100000, getModel: () => ({ maxTokens: 65536 }) } as never,
      droppedContent: 'history',
      maxSummaryTokens: 65536,
      compressedMemoryPrefix: 'Memory:',
    })
    expect(chat.mock.calls[0][0].maxTokens).toBe(65536)
  })
  it('counts large tool schema data fields and preserves complete tool argument data when chunking', async () => {
    const requests: ChatCompletionRequest[] = []
    const chat = vi.fn(async (request: ChatCompletionRequest) => {
      if (JSON.stringify(request.messages).length > 20000)
        throw new Error(
          "400 This model's maximum context length is exceeded (context_length_exceeded)"
        )
      requests.push(request)
      return response('stop', 'dense checkpoint')
    })
    const messages = source.map((message) =>
      message.id === 'call-id'
        ? {
            ...message,
            toolCalls: [
              {
                ...message.toolCalls![0],
                function: {
                  name: 'read',
                  arguments: JSON.stringify({
                    data: 'DATA_START ' + 'ab '.repeat(12000) + ' DATA_END',
                  }),
                },
              },
            ],
          }
        : message
    )
    await generateContextSummaryWithLLM({
      provider: { chat, maxContextTokens: 5000 } as never,
      droppedContent: '',
      messages,
      maxSummaryTokens: 400,
      compressedMemoryPrefix: 'Memory:',
    })
    expect(requests.length).toBeGreaterThan(1)
    expect(JSON.stringify(requests)).toContain('DATA_START')
    expect(JSON.stringify(requests)).toContain('DATA_END')
    // Fixed overhead that cannot be split (a huge tool schema) still fails, but only after retrying.
    const blocked = vi.fn(async (_request: ChatCompletionRequest) => {
      throw new Error(
        "400 This model's maximum context length is exceeded (context_length_exceeded)"
      )
    })
    await expect(
      generateContextSummaryWithLLM({
        provider: { chat: blocked, maxContextTokens: 5000 } as never,
        droppedContent: 'history',
        tools: [
          {
            name: 'read',
            parameters: {
              type: 'object',
              properties: { data: { description: 'x'.repeat(30000) } },
            },
          },
        ] as never,
        maxSummaryTokens: 400,
        compressedMemoryPrefix: 'Memory:',
      })
    ).rejects.toThrow(/fit/)
    expect(blocked).toHaveBeenCalled()
  })
  it('summarizes every span of oversized input through bounded requests', async () => {
    const requests: ChatCompletionRequest[] = []
    const chat = vi.fn(async (request: ChatCompletionRequest) => {
      if (JSON.stringify(request.messages).length > 20000)
        throw new Error(
          "400 This model's maximum context length is exceeded (context_length_exceeded)"
        )
      requests.push(request)
      return response('stop', 'dense checkpoint')
    })
    const content = 'START ' + 'ab '.repeat(12000) + ' END_SUFFIX'
    await generateContextSummaryWithLLM({
      provider: { chat, maxContextTokens: 5000 } as never,
      droppedContent: content,
      maxSummaryTokens: 400,
      compressedMemoryPrefix: 'Memory:',
    })
    expect(requests.length).toBeGreaterThan(1)
    expect(JSON.stringify(requests)).toContain('START')
    expect(JSON.stringify(requests)).toContain('END_SUFFIX')
    for (const request of requests) {
      expect(JSON.stringify(request.messages).length).toBeLessThanOrEqual(20000)
    }
  })

  it('accepts merged checkpoints that are slightly longer than their input', async () => {
    // A faithful checkpoint with its span headers can exceed the raw text it
    // was built from; recursion is already bounded, so this must not throw.
    // The budget still forces the initial request to overflow, so the split
    // path runs — and its merged checkpoint (longer than 'ab') is accepted.
    const chat = vi.fn(async (request: ChatCompletionRequest) => {
      const payload = JSON.stringify(request.messages)
      if (payload.length > 2000)
        throw new Error(
          "400 This model's maximum context length is exceeded (context_length_exceeded)"
        )
      return response('stop', payload.length > 1000 ? 'CHECKPOINT_HEADER_MARKER' : 'checkpoint')
    })
    const result = await generateContextSummaryWithLLM({
      provider: { chat, maxContextTokens: 5000 } as never,
      droppedContent: 'ab',
      maxSummaryTokens: 400,
      compressedMemoryPrefix: 'Memory:',
    })
    expect(result.summary).toBe('CHECKPOINT_HEADER_MARKER')
    expect(chat.mock.calls.length).toBeGreaterThanOrEqual(1)
  })
})
