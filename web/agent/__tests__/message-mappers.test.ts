import { describe, expect, it } from 'vitest'
import type { Message } from '../message-types'
import {
  extractTextContent,
  internalToPiMessages,
  parseToolArgs,
  piToInternalMessage,
} from '../loop/message-mappers'

describe('message-mappers', () => {
  it('preserves completion reasons and omits empty turns from model history', () => {
    const model = { api: 'openai', provider: 'openai', id: 'test' } as never
    const base = { role: 'assistant', provider: 'openai', model: 'test', timestamp: 1 }
    const empty = piToInternalMessage({
      ...base,
      content: [{ type: 'thinking', thinking: 'thinking' }],
      stopReason: 'length',
    } as never)!
    expect(empty).toMatchObject({ kind: 'empty', stopReason: 'length', content: null })
    expect(internalToPiMessages([empty], model, '')).toEqual([])
    expect(
      internalToPiMessages(
        [{ id: 'u', role: 'user', kind: 'empty', content: 'keep', timestamp: 1 }],
        model,
        ''
      )
    ).toHaveLength(1)

    const partial = piToInternalMessage({
      ...base,
      content: [{ type: 'text', text: 'partial' }],
      stopReason: 'length',
    } as never)!
    expect(partial.stopReason).toBe('length')
    expect(internalToPiMessages([partial], model, '')[0]).toMatchObject({ stopReason: 'length' })

    const tool = piToInternalMessage({
      ...base,
      content: [{ type: 'toolCall', id: 't', name: 'read', arguments: {} }],
      stopReason: 'toolUse',
    } as never)!
    expect(tool.kind).not.toBe('empty')
  })
  it('keeps an image-only assistant turn as real output', () => {
    const base = { role: 'assistant', provider: 'openai', model: 'test', timestamp: 1 }
    const imageOnly = piToInternalMessage({
      ...base,
      content: [{ type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png' }],
      stopReason: 'stop',
    } as never)!
    // Image blocks are visible output: not classified as empty and preserved
    // on the message so the UI can render them.
    expect(imageOnly.kind).not.toBe('empty')
    expect(imageOnly.images).toEqual([{ data: 'aW1hZ2U=', mimeType: 'image/png' }])
    // The wire form round-trips the image block back into provider history
    // (issue #165, item 4): without it the turn after an image-only reply
    // would send an empty assistant message and the model would lose the
    // context of what it just produced. The image block must survive the
    // mapping — dropping the base64 here was the old bug. The model declares
    // image input: vision-capable models keep the real image block.
    const wire = internalToPiMessages(
      [imageOnly],
      { api: 'openai', provider: 'openai', id: 'test', input: ['text', 'image'] } as never,
      ''
    )
    expect(wire).toHaveLength(1)
    expect(wire[0]).toMatchObject({ role: 'assistant' })
    expect((wire[0] as { content: Array<{ type: string }> }).content).toContainEqual({
      type: 'image',
      data: 'aW1hZ2U=',
      mimeType: 'image/png',
    })
  })
  it('drops assistant image blocks for text-only models but keeps the turn non-empty', () => {
    const model = { api: 'openai', provider: 'openai', id: 'test' } as never
    const base = { role: 'assistant', provider: 'openai', model: 'test', timestamp: 1 }
    const imageOnly = piToInternalMessage({
      ...base,
      content: [{ type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png' }],
      stopReason: 'stop',
    } as never)!
    // Mirrors the user branch's `model.input.includes('image')` guard: a
    // text-only model must not receive image blocks on assistant turns.
    const wire = internalToPiMessages([imageOnly], model, '')
    expect(wire).toHaveLength(1)
    const content = (wire[0] as { content: Array<{ type: string; text?: string }> }).content
    expect(content.some((part) => part.type === 'image')).toBe(false)
    // Dropping the images must not leave a fully-empty assistant message.
    expect(content.some((part) => part.type === 'text' && part.text)).toBe(true)
    expect(JSON.stringify(wire)).not.toContain('aW1hZ2U=')
  })
  it('strips orphaned tool results even when no assistant turn is dropped', () => {
    // A history repaired by an earlier version of the filter kept the tool
    // result of a removed failed assistant turn. No incomplete turn remains,
    // but the result still has no owning call in the array — strict providers
    // reject the whole request over it.
    const messages: Message[] = [
      { id: 'u', role: 'user', content: 'hi', timestamp: 1 },
      {
        id: 'orphan-result',
        role: 'tool',
        toolCallId: 'ghost-call',
        name: 'read',
        content: 'result of a long-gone call',
        timestamp: 2,
      },
      {
        id: 'a1',
        role: 'assistant',
        content: 'done',
        toolCalls: [
          { id: 'tc-live', type: 'function', function: { name: 'read', arguments: '{}' } },
        ],
        timestamp: 3,
      },
      {
        id: 'r1',
        role: 'tool',
        toolCallId: 'tc-live',
        name: 'read',
        content: 'live result',
        timestamp: 4,
      },
    ]
    const model = { api: 'openai', provider: 'openai', id: 'test' } as never
    const wire = internalToPiMessages(messages, model, '')
    expect(wire).toHaveLength(3)
    expect(JSON.stringify(wire)).not.toContain('ghost-call')
    expect(JSON.stringify(wire)).toContain('live result')
  })
  it('persists UI traces separately from the model conversation', () => {
    const deferred = [
      { sourceCallId: 'child', sequence: 0, content: [{ type: 'text', text: 'observation' }] },
    ]
    const mapped = piToInternalMessage({
      role: 'toolResult',
      toolCallId: 'parent',
      toolName: 'run_code',
      content: [{ type: 'text', text: 'final result' }],
      details: { displayContent: 'PRIVATE_TRACE', deferred },
      isError: false,
      timestamp: 1,
    } as never)!
    expect(mapped.displayContent).toBe('PRIVATE_TRACE')
    expect(mapped.deferredContext).toEqual(deferred)
    const messages: Message[] = [
      {
        id: 'a',
        role: 'assistant',
        content: null,
        timestamp: 0,
        toolCalls: [
          { id: 'parent', type: 'function', function: { name: 'run_code', arguments: '{}' } },
        ],
      },
      mapped,
    ]
    const wire = internalToPiMessages(
      messages,
      { api: 'openai', provider: 'openai', id: 'test-model' } as never,
      ''
    )
    expect(JSON.stringify(wire)).not.toContain('PRIVATE_TRACE')
    expect(JSON.stringify(wire)).toContain('final result')
  })
  it('preserves interleaved text and images exactly through persistence and replay', () => {
    const content = [
      { type: 'text', text: 'first' },
      { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
      { type: 'text', text: 'second' },
      { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
    ]
    const mapped = piToInternalMessage({
      role: 'toolResult',
      toolCallId: 'parent',
      toolName: 'run_code',
      content,
      isError: false,
      timestamp: 1,
    } as never)!
    expect(mapped.contentParts).toEqual(content)
    const messages: Message[] = [
      {
        id: 'a',
        role: 'assistant',
        content: null,
        timestamp: 0,
        toolCalls: [
          { id: 'parent', type: 'function', function: { name: 'run_code', arguments: '{}' } },
        ],
      },
      mapped,
    ]
    const wire = internalToPiMessages(
      messages,
      { api: 'openai', provider: 'openai', id: 'test-model', input: ['text', 'image'] } as never,
      ''
    )
    expect(wire[1]).toMatchObject({ role: 'toolResult', content })
    expect(JSON.stringify(wire).match(/iVBORw0KGgo=/g)).toHaveLength(2)
  })
  it('parseToolArgs returns invalid marker for malformed JSON', () => {
    expect(parseToolArgs('{bad-json')).toEqual({ __invalid_arguments: true })
  })

  it('internalToPiMessages preserves context summary and maps tool call args safely', () => {
    const messages: Message[] = [
      {
        id: 'm1',
        role: 'user',
        content: 'old user message',
        timestamp: 1,
      },
      {
        id: 'm2',
        role: 'assistant',
        kind: 'context_summary',
        content: 'summary body',
        timestamp: 2,
      },
      {
        id: 'm3',
        role: 'assistant',
        content: 'run tool',
        toolCalls: [
          {
            id: 'tc1',
            type: 'function',
            function: {
              name: 'read',
              arguments: '{not-json',
            },
          },
        ],
        timestamp: 3,
      },
    ]

    const mapped = internalToPiMessages(
      messages,
      { api: 'openai', provider: 'openai', id: 'test-model' } as never,
      'Earlier conversation summary:'
    )

    expect(mapped).toHaveLength(3)
    expect(mapped[0]).toMatchObject({
      role: 'user',
      content: 'Earlier conversation summary:\nsummary body',
    })

    const assistant = mapped[1] as {
      role: string
      content: Array<{ type: string; arguments?: unknown }>
    }
    expect(assistant.role).toBe('assistant')
    expect(assistant.content.find((item) => item.type === 'toolCall')).toMatchObject({
      type: 'toolCall',
      arguments: { __invalid_arguments: true },
    })
    expect(mapped[2]).toMatchObject({ role: 'toolResult', toolCallId: 'tc1' })
  })

  it('adds a synthetic tool result for an interrupted tool call before sending context', () => {
    const mapped = internalToPiMessages(
      [
        {
          id: 'assistant-1',
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'call-interrupted',
              type: 'function',
              function: { name: 'page_click', arguments: '{"selector":"#save"}' },
            },
          ],
          timestamp: 1,
        },
      ],
      { api: 'openai', provider: 'openai', id: 'test-model' } as never,
      'Earlier conversation summary:'
    )

    expect(mapped).toHaveLength(2)
    expect(mapped[1]).toMatchObject({
      role: 'toolResult',
      toolCallId: 'call-interrupted',
      toolName: 'page_click',
    })
  })

  it('drops tool calls of aborted assistant turns instead of emitting orphaned results', () => {
    const mapped = internalToPiMessages(
      [
        {
          id: 'assistant-aborted',
          role: 'assistant',
          content: null,
          kind: 'aborted',
          stopReason: 'aborted',
          toolCalls: [
            {
              id: 'call-orphan',
              type: 'function',
              function: { name: 'page_click', arguments: '{}' },
            },
          ],
          timestamp: 1,
        },
        {
          id: 'assistant-ok',
          role: 'assistant',
          content: 'done',
          timestamp: 2,
        },
      ],
      { api: 'openai', provider: 'openai', id: 'test-model' } as never,
      ''
    )

    // The aborted turn (and its tool call) must vanish entirely — no orphaned
    // toolResult placeholder for a call no assistant message declares.
    expect(JSON.stringify(mapped)).not.toContain('call-orphan')
    expect(mapped.filter((message) => message.role === 'assistant')).toHaveLength(1)
    expect(mapped.filter((message) => message.role === 'toolResult')).toHaveLength(0)
  })

  it('moves a delayed tool result directly after its tool call', () => {
    const mapped = internalToPiMessages(
      [
        {
          id: 'assistant-1',
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'call-delayed',
              type: 'function',
              function: { name: 'read', arguments: '{"path":"README.md"}' },
            },
          ],
          timestamp: 1,
        },
        { id: 'user-2', role: 'user', content: 'continue', timestamp: 2 },
        {
          id: 'tool-3',
          role: 'tool',
          toolCallId: 'call-delayed',
          name: 'read',
          content: 'README contents',
          timestamp: 3,
        },
      ],
      { api: 'openai', provider: 'openai', id: 'test-model' } as never,
      'Earlier conversation summary:'
    )

    expect(mapped.map((message) => message.role)).toEqual(['assistant', 'toolResult', 'user'])
    expect(mapped[1]).toMatchObject({
      toolCallId: 'call-delayed',
      content: [{ text: 'README contents' }],
    })
  })

  it('sends uploaded raster images as vision parts but keeps SVG as a text-readable file', () => {
    const wire = internalToPiMessages(
      [
        {
          id: 'u-mixed-images',
          role: 'user',
          content: 'Compare these two logos',
          assets: [
            {
              id: 'asset-png',
              name: 'logo.png',
              size: 200,
              mimeType: 'image/png',
              direction: 'upload',
              createdAt: 1,
              ocrBase64: 'cG5n',
            },
            {
              id: 'asset-svg',
              name: 'logo.svg',
              size: 120,
              mimeType: 'image/svg+xml',
              direction: 'upload',
              createdAt: 1,
              ocrBase64: 'PHN2Zy8+',
            },
          ],
          timestamp: 1,
        },
      ],
      { api: 'openai', provider: 'openai', id: 'vision-model', input: ['text', 'image'] } as never,
      ''
    )

    // PNG keeps the multimodal vision part; SVG must never become an image
    // part (providers reject image/svg+xml data URIs and fail the request).
    const parts = (
      wire[0] as {
        content: Array<{ type: string; data?: string; mimeType?: string; text?: string }>
      }
    ).content
    expect(parts.filter((part) => part.type === 'image')).toEqual([
      { type: 'image', data: 'cG5n', mimeType: 'image/png' },
    ])
    // SVG is still announced as an attached file with a read hint.
    const text = parts.find((part) => part.type === 'text')?.text ?? ''
    expect(text).toContain('Uploaded: logo.svg (image/svg+xml')
    expect(text).toContain('Use read vfs://assets/<filename> to read file contents.')
    expect(JSON.stringify(wire)).not.toContain('PHN2Zy8+')
  })

  it('maps a persisted read_image handoff as a user multimodal message', () => {
    const mapped = internalToPiMessages(
      [
        {
          id: 'read-image-handoff',
          role: 'user',
          content: 'AI requested to read chart.png',
          contentParts: [
            { type: 'text', text: 'AI requested to read chart.png' },
            { type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png' },
          ],
          readImageHandoff: {
            path: 'charts/chart.png',
            mimeType: 'image/png',
            ocrStatus: 'not_needed',
          },
          timestamp: 1,
        },
      ],
      { api: 'openai', provider: 'openai', id: 'vision-model', input: ['text', 'image'] } as never,
      'Earlier conversation summary:'
    )

    expect(mapped).toEqual([
      expect.objectContaining({
        role: 'user',
        content: [
          { type: 'text', text: 'AI requested to read chart.png' },
          { type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png' },
        ],
      }),
    ])
  })

  it('preserves screenshot image parts when replaying a persisted tool result', () => {
    const mapped = internalToPiMessages(
      [
        {
          id: 'assistant-1',
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'call-screenshot',
              type: 'function',
              function: { name: 'page_screenshot', arguments: '{}' },
            },
          ],
          timestamp: 1,
        },
        {
          id: 'tool-1',
          role: 'tool',
          toolCallId: 'call-screenshot',
          name: 'page_screenshot',
          content: 'Screenshot captured.',
          contentParts: [
            { type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png' },
            { type: 'text', text: 'Screenshot captured.' },
          ],
          timestamp: 2,
        },
      ],
      { api: 'openai', provider: 'openai', id: 'test-model' } as never,
      'Earlier conversation summary:'
    )

    expect(mapped[1]).toMatchObject({
      role: 'toolResult',
      content: expect.arrayContaining([
        expect.objectContaining({ type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png' }),
      ]),
    })
  })

  it('extractTextContent and piToInternalMessage map tool results correctly', () => {
    expect(
      extractTextContent([
        { type: 'text', text: 'hello' },
        { type: 'thinking', thinking: ' world' },
      ])
    ).toBe('hello world')

    const internal = piToInternalMessage({
      role: 'toolResult',
      toolCallId: 'tc2',
      toolName: 'search',
      content: [{ type: 'text', text: 'ok' }],
      isError: false,
      timestamp: 10,
    } as never)

    expect(internal).toMatchObject({
      role: 'tool',
      toolCallId: 'tc2',
      name: 'search',
      content: 'ok',
    })
    expect(internal?.timestamp).toBe(10)
  })

  it('piToInternalMessage preserves upstream timestamps for assistant and toolResult', () => {
    const assistant = piToInternalMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'done' }],
      provider: 'openai',
      model: 'gpt-4o',
      usage: { input: 1, output: 2, totalTokens: 3 },
      timestamp: 123456,
    } as never)
    expect(assistant).toMatchObject({
      role: 'assistant',
      content: 'done',
      timestamp: 123456,
      usage: { provider: 'openai', model: 'gpt-4o' },
    })

    const tool = piToInternalMessage({
      role: 'toolResult',
      toolCallId: 'tc3',
      toolName: 'read',
      content: [{ type: 'text', text: 'file' }],
      isError: false,
      timestamp: 789012,
    } as never)
    expect(tool).toMatchObject({ role: 'tool', content: 'file', timestamp: 789012 })
  })
})
