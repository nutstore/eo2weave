import { render, screen } from '@testing-library/react'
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

  it('falls back to the ordinary tool card when nothing is pending', () => {
    render(
      <ToolCallDisplay
        toolCall={toolCall('switch_agent_mode', { mode: 'act', reason: 'need to write files' })}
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
