import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearPendingQuestions,
  getPendingConversationIds,
  getPendingQuestion,
  removePendingQuestion,
  setPendingQuestion,
  subscribePendingQuestions,
} from '../pending-question.store'

function question(conversationId: string, toolCallId = 'call-1') {
  return {
    conversationId,
    toolCallId,
    question: 'Allow?',
    type: 'yes_no' as const,
    defaultAnswer: 'no',
    resolve: vi.fn(),
  }
}

afterEach(() => {
  clearPendingQuestions('conv-a')
  clearPendingQuestions('conv-b')
})

describe('pending-question.store — subscription surface', () => {
  it('returns a reference-stable id set until something changes', () => {
    // useSyncExternalStore re-renders on every new reference: a freshly built
    // Set per call would loop forever.
    const first = getPendingConversationIds()
    expect(getPendingConversationIds()).toBe(first)

    setPendingQuestion(question('conv-a'))
    const afterSet = getPendingConversationIds()
    expect(afterSet).not.toBe(first)
    expect([...afterSet]).toEqual(['conv-a'])
    expect(getPendingConversationIds()).toBe(afterSet)
  })

  it('notifies subscribers when a question appears and when it is answered', () => {
    const listener = vi.fn()
    const unsubscribe = subscribePendingQuestions(listener)

    setPendingQuestion(question('conv-a'))
    expect(listener).toHaveBeenCalledTimes(1)
    expect([...getPendingConversationIds()]).toEqual(['conv-a'])

    removePendingQuestion('conv-a', 'call-1')
    expect(listener).toHaveBeenCalledTimes(2)
    expect([...getPendingConversationIds()]).toEqual([])

    unsubscribe()
    setPendingQuestion(question('conv-b'))
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('does not notify when a removal removes nothing', () => {
    // Every answer path calls removePendingQuestion, including ones where a
    // reset already cleared the question — a spurious notify there would
    // re-render the whole sidebar for nothing.
    const listener = vi.fn()
    const unsubscribe = subscribePendingQuestions(listener)

    removePendingQuestion('conv-a', 'never-registered')
    expect(listener).not.toHaveBeenCalled()

    unsubscribe()
  })

  it('notifies once for a reset that clears several questions', () => {
    const listener = vi.fn()
    setPendingQuestion(question('conv-a', 'call-1'))
    setPendingQuestion(question('conv-a', 'call-2'))
    const unsubscribe = subscribePendingQuestions(listener)

    clearPendingQuestions('conv-a')

    expect(listener).toHaveBeenCalledTimes(1)
    expect([...getPendingConversationIds()]).toEqual([])
    expect(getPendingQuestion('conv-a', 'call-1')).toBeUndefined()
    unsubscribe()
  })

  it('resolves every cleared question as declined so no executor stays blocked', () => {
    const first = question('conv-a', 'call-1')
    const second = question('conv-a', 'call-2')
    setPendingQuestion(first)
    setPendingQuestion(second)

    clearPendingQuestions('conv-a')

    for (const q of [first, second]) {
      expect(q.resolve).toHaveBeenCalledWith({ answer: 'no', confirmed: false, timed_out: false })
    }
  })
})
