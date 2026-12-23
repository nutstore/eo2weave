/**
 * Pure-logic regression tests for the context-summary splitter.
 *
 * Contract under test (review finding F1): the assistant→tool-results chain is
 * atomic. splitGroup must never split at a boundary that puts a tool result in
 * a different half than the assistant turn whose tool call it answers, and
 * messagesToChatMessages must not invent a synthetic '{status:interrupted}'
 * result for a call whose real result is still present in the same half.
 */

import { describe, expect, it } from 'vitest'
import { groupMessages, splitGroup, splitMessageInTwo, toolChainEnd } from '../loop/context-summary'
import { messagesToChatMessages, type ChatMessage } from '../llm/llm-provider'
import type { Message } from '../message-types'

const toolCall = (id: string) => ({
  id,
  type: 'function' as const,
  function: { name: 'read', arguments: '{"path":"a"}' },
})
const assistantWithCall = (id: string, callId: string): Message => ({
  id,
  role: 'assistant',
  content: null,
  toolCalls: [toolCall(callId)],
  timestamp: 1,
})
const toolResult = (id: string, callId: string): Message => ({
  id,
  role: 'tool',
  toolCallId: callId,
  content: 'result',
  timestamp: 2,
})

/** Every tool result in `half` sits right after the assistant turn owning its call. */
const expectNoOrphanedResults = (half: Message[]) => {
  for (let i = 0; i < half.length; i++) {
    if (half[i]!.role !== 'tool') continue
    const owner = half[i - 1]
    expect(
      owner?.toolCalls?.some((call) => call.id === half[i]!.toolCallId),
      `tool result ${half[i]!.id} orphaned in half`
    ).toBe(true)
  }
}

describe('groupMessages / toolChainEnd', () => {
  it('groups each tool result with the assistant turn that called it', () => {
    const messages: Message[] = [
      { id: 'u1', role: 'user', content: 'go', timestamp: 0 },
      assistantWithCall('a1', 'c1'),
      toolResult('r1', 'c1'),
      toolResult('r1b', 'c1'),
      { id: 'u2', role: 'user', content: 'more', timestamp: 3 },
    ]
    expect(groupMessages(messages)).toEqual([
      [messages[0]],
      [messages[1], messages[2], messages[3]],
      [messages[4]],
    ])
  })

  it('treats the assistant→results chain as one atomic span', () => {
    const group = [assistantWithCall('a1', 'c1'), toolResult('r1', 'c1')]
    expect(toolChainEnd(group, 0)).toBe(2)
  })

  it('does not chain a tool result onto a call from an earlier assistant turn', () => {
    const group = [
      assistantWithCall('a1', 'c1'),
      toolResult('r1', 'c1'),
      assistantWithCall('a2', 'c2'),
    ]
    expect(toolChainEnd(group, 0)).toBe(2)
    expect(toolChainEnd(group, 2)).toBe(3)
  })

  it('treats a lone message as a span of one', () => {
    expect(toolChainEnd([{ id: 'u1', role: 'user', content: 'x', timestamp: 0 }], 0)).toBe(1)
    expect(toolChainEnd([assistantWithCall('a1', 'c1')], 0)).toBe(1)
  })
})

describe('splitGroup keeps tool chains atomic', () => {
  it('never separates a tool result from its owning assistant turn', () => {
    const group: Message[] = [
      { id: 'big', role: 'user', content: 'x'.repeat(1000), timestamp: 0 },
      assistantWithCall('a1', 'c1'),
      toolResult('r1', 'c1'),
    ]
    const halves = splitGroup(group)
    expect(halves).not.toBeNull()
    const [first, second] = halves!
    for (const half of [first, second]) expectNoOrphanedResults(half)
    // The only splittable message is the oversized user turn; the call/result
    // pair must end up together in whichever half received the split tail.
    const containingResult = [first, second].find((half) => half.some((m) => m.role === 'tool'))!
    expect(containingResult.some((m) => m.toolCalls?.some((call) => call.id === 'c1'))).toBe(true)
  })

  it('skips a tool-bearing group entirely when nothing else is splittable', () => {
    const group: Message[] = [assistantWithCall('a1', 'c1'), toolResult('r1', 'c1')]
    expect(splitGroup(group)).toBeNull()
  })

  it('still splits the non-chain messages around an atomic chain', () => {
    const group: Message[] = [
      { id: 'head', role: 'user', content: 'y'.repeat(400), timestamp: 0 },
      assistantWithCall('a1', 'c1'),
      toolResult('r1', 'c1'),
      { id: 'tail', role: 'user', content: 'z'.repeat(400), timestamp: 3 },
    ]
    const halves = splitGroup(group)
    expect(halves).not.toBeNull()
    for (const half of halves!) expectNoOrphanedResults(half)
  })

  it('rejects splitting an assistant message that carries tool calls', () => {
    expect(splitMessageInTwo(assistantWithCall('a1', 'c1'))).toBeNull()
  })
})

describe('retry-path conversion keeps call/result pairing', () => {
  it('inserts no synthetic interrupted result when the real result is in the same half', () => {
    const half: Message[] = [assistantWithCall('a1', 'c1'), toolResult('r1', 'c1')]
    const chat: ChatMessage[] = messagesToChatMessages(half)
    expect(chat.filter((msg) => msg.role === 'tool')).toHaveLength(1)
    expect(JSON.stringify(chat)).not.toContain('interrupted')
  })

  it('leaves a well-formed half byte-identical in tool structure after conversion', () => {
    const half: Message[] = [
      { id: 'u1', role: 'user', content: 'x'.repeat(200), timestamp: 0 },
      assistantWithCall('a1', 'c1'),
      toolResult('r1', 'c1'),
    ]
    const chat = messagesToChatMessages(half)
    const callIndex = chat.findIndex((msg) => msg.tool_calls?.some((call) => call.id === 'c1'))
    expect(callIndex).toBeGreaterThanOrEqual(0)
    expect(chat[callIndex + 1]).toMatchObject({
      role: 'tool',
      tool_call_id: 'c1',
      content: 'result',
    })
    expect(chat.filter((msg) => msg.role === 'tool')).toHaveLength(1)
  })
})
