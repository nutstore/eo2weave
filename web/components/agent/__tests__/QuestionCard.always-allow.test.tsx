import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/i18n', () => ({
  useT: () => (key: string) => key,
}))

import { QuestionCard } from '../QuestionCard'
import { ToolCallDisplay } from '../ToolCallDisplay'
import { clearPendingQuestions, setPendingQuestion } from '@/store/pending-question.store'

/**
 * "Always allow for this conversation" is a standing grant, so it is opt-in per
 * question (`memoryKey`) and only meaningful for a yes/no approval — for a
 * choice among options there is nothing to record.
 */
describe('QuestionCard — always allow', () => {
  it('offers the button for a yes/no question that declared a memory key', () => {
    const onAlwaysAllow = vi.fn()
    render(
      <QuestionCard
        question="Write 3 files to disk?"
        type="yes_no"
        memoryKey="sync-to-disk"
        onAnswer={() => {}}
        onAlwaysAllow={onAlwaysAllow}
      />
    )

    const button = screen.getByRole('button', { name: 'questionCard.alwaysAllow' })
    button.click()
    expect(onAlwaysAllow).toHaveBeenCalledTimes(1)
  })

  it('does not offer it when the question declared no memory key', () => {
    render(<QuestionCard question="Which engine?" type="yes_no" onAnswer={() => {}} onAlwaysAllow={() => {}} />)

    expect(screen.queryByRole('button', { name: 'questionCard.alwaysAllow' })).toBeNull()
  })

  it('does not offer it for a choice among options', () => {
    // "Always allow" is an approval, not an option: recording it would have to
    // pick one of the choices on the user's behalf.
    render(
      <QuestionCard
        question="Which engine?"
        type="single_choice"
        options={[{ label: 'Postgres' }, { label: 'SQLite' }]}
        memoryKey="some-key"
        onAnswer={() => {}}
        onAlwaysAllow={() => {}}
      />
    )

    expect(screen.queryByRole('button', { name: 'questionCard.alwaysAllow' })).toBeNull()
  })
})

describe('ToolCallDisplay — always allow resolves a remembered grant', () => {
  afterEach(() => clearPendingQuestions('conv-a'))

  it('resolves { confirmed: true, remembered: true } so the executor can record it', () => {
    const resolve = vi.fn()
    setPendingQuestion({
      conversationId: 'conv-a',
      toolCallId: 'call-1',
      question: 'Write 3 files to disk?',
      type: 'yes_no',
      defaultAnswer: 'no',
      memoryKey: 'sync-to-disk',
      resolve,
    })

    render(
      <ToolCallDisplay
        toolCall={{
          id: 'call-1',
          type: 'function',
          function: { name: 'ask_user_question', arguments: '{}' },
        }}
        conversationId="conv-a"
      />
    )

    screen.getByRole('button', { name: 'questionCard.alwaysAllow' }).click()

    // The UI only reports the click; the grant itself is recorded by the tool
    // executor, so authorization state never originates in a component.
    expect(resolve).toHaveBeenCalledWith({
      answer: 'yes',
      confirmed: true,
      timed_out: false,
      remembered: true,
    })
  })
})
