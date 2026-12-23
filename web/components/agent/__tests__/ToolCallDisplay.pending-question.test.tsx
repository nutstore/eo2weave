import { render, screen, act } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The card is a layout concern here, not a translation one: echo the key back.
vi.mock('@/i18n', () => ({
  useT: () => (key: string) => key,
}))

import { ToolCallDisplay } from '../ToolCallDisplay'
import { clearPendingQuestions, setPendingQuestion } from '@/store/pending-question.store'

function toolCall(name: string, args: Record<string, unknown>) {
  return {
    id: 'call-1',
    type: 'function' as const,
    function: { name, arguments: JSON.stringify(args) },
  }
}

/**
 * Regression guard for the render decision: the card used to be gated on
 * `toolName === 'ask_user_question'`, so any other tool that asked the user
 * through context.askUserQuestion() registered a question that nothing ever
 * rendered — the executor blocked forever with no UI to answer.
 */
describe('ToolCallDisplay — pending question card', () => {
  afterEach(() => {
    clearPendingQuestions('conv-a')
  })

  it('renders the question card for a tool that is not ask_user_question', () => {
    setPendingQuestion({
      conversationId: 'conv-a',
      toolCallId: 'call-1',
      question: 'Switch this conversation to Act mode?',
      type: 'yes_no',
      defaultAnswer: 'no',
      resolve: () => {},
    })

    render(
      <ToolCallDisplay
        toolCall={toolCall('switch_agent_mode', { mode: 'act', reason: 'need to write files' })}
        conversationId="conv-a"
      />
    )

    // The question text and the answer buttons come from the PENDING record,
    // not from the tool arguments (switch_agent_mode has no `question` arg).
    expect(screen.getByText('Switch this conversation to Act mode?')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'questionCard.yes' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'questionCard.no' })).toBeInTheDocument()
  })

  /**
   * Regression guard for the RENDER TIMING: in a live run the executor
   * registers the question AFTER the tool row's render flush, and the memoized
   * row has no prop change while it waits for an answer. The component must
   * re-render on registration (store subscription) or the card never appears
   * and the run stays blocked on a question the user cannot see.
   */
  it('renders the card when the question is registered after the first render', () => {
    render(
      <ToolCallDisplay
        toolCall={toolCall('switch_agent_mode', { mode: 'act', reason: 'need to write files' })}
        conversationId="conv-a"
      />
    )

    // Mirror the live sequence: row is already on screen, THEN the executor
    // registers the pending question (no prop change in between).
    expect(screen.queryByText('Switch this conversation to Act mode?')).toBeNull()
    act(() => {
      setPendingQuestion({
        conversationId: 'conv-a',
        toolCallId: 'call-1',
        question: 'Switch this conversation to Act mode?',
        type: 'yes_no',
        defaultAnswer: 'no',
        resolve: () => {},
      })
    })

    expect(screen.getByText('Switch this conversation to Act mode?')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'questionCard.yes' })).toBeInTheDocument()
  })

  it('falls back to the ordinary tool card when nothing is pending', () => {
    render(
      <ToolCallDisplay
        toolCall={toolCall('switch_agent_mode', { mode: 'act', reason: 'need to write files' })}
        conversationId="conv-a"
      />
    )

    expect(screen.queryByRole('button', { name: 'questionCard.yes' })).toBeNull()
  })

  it('does not render a card for a FAILED ask_user_question call', () => {
    // A rejected call (e.g. `options` passed to a yes_no) returns an error
    // envelope. Rendering it as a card marked "answered" with no answer reads as
    // "the agent asked and I answered" for a question that was never asked.
    render(
      <ToolCallDisplay
        toolCall={toolCall('ask_user_question', {
          question: 'Apply migrations?',
          type: 'yes_no',
          options: [{ label: 'x' }],
        })}
        result={JSON.stringify({
          ok: false,
          error: {
            code: 'INVALID_INPUT',
            message: 'Parameter "options" is not allowed when type is "yes_no".',
          },
        })}
        conversationId="conv-a"
      />
    )

    expect(screen.queryByRole('button', { name: 'questionCard.yes' })).toBeNull()
  })

  it('still renders the card for ask_user_question without a pending record', () => {
    render(
      <ToolCallDisplay
        toolCall={toolCall('ask_user_question', { question: 'Apply migrations?', type: 'yes_no' })}
        conversationId="conv-a"
      />
    )

    // ask_user_question keeps its own path: the tool arguments carry the card.
    expect(screen.getByText('Apply migrations?')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'questionCard.yes' })).toBeInTheDocument()
  })
})
