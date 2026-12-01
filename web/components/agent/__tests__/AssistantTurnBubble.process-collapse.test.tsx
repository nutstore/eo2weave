// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AssistantTurnBubble } from '../AssistantTurnBubble'
import type { Message, ToolCall } from '@/agent/message-types'

/**
 * A finished turn with many rounds must not render one row per round: the
 * rounds fold into a single "run process" disclosure so the answer is the only
 * thing left to read. These tests pin the three behaviours that matter —
 * below-threshold turns are untouched, above-threshold turns collapse, and a
 * failed turn opens the log by default.
 */

vi.mock('@/i18n', () => ({
  useT: () => (key: string) => key,
}))

vi.mock('@/store/settings.store', () => ({
  useSettingsStore: (selector?: (state: unknown) => unknown) => {
    const state = { maxIterations: 20, setMaxIterations: vi.fn() }
    return selector ? selector(state) : state
  },
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useParams: () => ({}),
  useSearchParams: () => new URLSearchParams(),
}))

// The tool row itself is irrelevant here — only whether it is rendered inline
// or behind the disclosure. A stub keeps the assertion free of renderer changes.
vi.mock('../ToolCallDisplay', () => ({
  ToolCallDisplay: ({ toolCall }: { toolCall: ToolCall }) => (
    <div data-testid="tool-call">{toolCall.function.name}</div>
  ),
}))

function toolMessage(id: string, name: string, timestamp: number): Message {
  return {
    id,
    role: 'assistant',
    content: null,
    timestamp,
    toolCalls: [{ id: `${id}-tc`, type: 'function', function: { name, arguments: '{}' } }],
  }
}

const answerMessage = (id: string, timestamp: number): Message => ({
  id,
  role: 'assistant',
  content: 'All done.',
  timestamp,
})

afterEach(() => cleanup())

describe('AssistantTurnBubble finished-turn process collapse', () => {
  it('collapses many tool-only rounds into one disclosure row', () => {
    const turn = {
      type: 'assistant' as const,
      messages: [
        toolMessage('m1', 'read', 1),
        toolMessage('m2', 'edit', 2),
        toolMessage('m3', 'bash', 3),
        answerMessage('m4', 4),
      ],
      timestamp: 1,
      totalUsage: null,
    }

    const { container, getByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />
    )

    // The answer stays visible; the three rounds are gone from the stream.
    expect(container.textContent).toContain('All done.')
    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(0)

    const disclosure = getByText('conversation.turnProcess.title')
    expect(disclosure.closest('button')?.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(disclosure)
    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(3)
  })

  it('puts even a two-round turn in the same container (nothing moves into a box later)', () => {
    const turn = {
      type: 'assistant' as const,
      messages: [toolMessage('m1', 'read', 1), toolMessage('m2', 'edit', 2), answerMessage('m3', 3)],
      timestamp: 1,
      totalUsage: null,
    }

    const { container, getByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />
    )

    // Same container as a long turn — the count no longer decides whether the
    // box exists, only how much it holds.
    expect(container.textContent).toContain('conversation.turnProcess.title')
    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(0)
    expect(container.textContent).toContain('All done.')

    fireEvent.click(getByText('conversation.turnProcess.title'))
    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(2)
  })

  it('opens the log by default when the turn failed', () => {
    const turn = {
      type: 'assistant' as const,
      messages: [
        toolMessage('m1', 'read', 1),
        toolMessage('m2', 'edit', 2),
        toolMessage('m3', 'bash', 3),
        {
          id: 'm4',
          role: 'assistant' as const,
          content: null,
          kind: 'error' as const,
          errorMessage: 'provider diagnostic',
          timestamp: 4,
        },
      ],
      timestamp: 1,
      totalUsage: null,
    }

    const { container, getByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />
    )

    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(3)
    expect(getByText('conversation.turnProcess.title').closest('button')?.getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent).toContain('provider diagnostic')
  })
})
