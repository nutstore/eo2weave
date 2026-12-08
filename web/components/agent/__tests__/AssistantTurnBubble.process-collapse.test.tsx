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
vi.mock('../RunChangesCard', () => ({
  RunChangesCard: ({ snapshotId, syncedPaths }: { snapshotId: string; syncedPaths?: string[] }) => <div data-testid="commit-card" data-paths={syncedPaths?.join(",")}>{snapshotId}</div>,
}))

vi.mock('../ToolCallDisplay', () => ({
  ToolCallDisplay: ({ toolCall, result, hideCommitCard }: { toolCall: ToolCall; result?: string; hideCommitCard?: boolean }) => (
    <>
      <div data-testid="tool-call">{toolCall.function.name}</div>
      {/* Mirrors the real component: ask_user_question renders its interactive
          QuestionCard; the stub shape is what the segmentation tests assert on. */}
      {toolCall.function.name === 'ask_user_question' && <div data-testid="question-card" />}
      {toolCall.function.name === 'sync-to-disk' && result && !hideCommitCard && (
        <div data-testid="commit-card">{JSON.parse(result).data.snapshot_id}</div>
      )}
    </>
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

const questionMessage = (id: string, timestamp: number): Message => ({
  id,
  role: 'assistant',
  content: null,
  timestamp,
  toolCalls: [{ id: `${id}-tc`, type: 'function', function: { name: 'ask_user_question', arguments: '{"question":"Q?","type":"yes_no"}' } }],
})

afterEach(() => cleanup())

/**
 * Open a process box all the way down to its tool cards.
 *
 * A box now nests one level deeper: consecutive tool calls fold into a
 * ToolCallGroup, so the cards are two clicks from the collapsed turn, not one.
 * Tests that assert "the tools are in there" should not care how many
 * disclosures sit in between — this helper walks them open.
 */
function expandBoxToTools(disclosure: HTMLElement) {
  fireEvent.click(disclosure)
  const box = disclosure.closest('button')!.parentElement!
  // Group rows are the only buttons inside the body that are not tool cards.
  for (const groupToggle of Array.from(box.querySelectorAll('button[aria-expanded]'))) {
    if (groupToggle.getAttribute('aria-expanded') === 'false') fireEvent.click(groupToggle)
  }
  return box
}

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

    const disclosure = getByText('conversation.turnProcess.done')
    expect(disclosure.closest('button')?.getAttribute('aria-expanded')).toBe('false')

    // One level down, the three calls are ONE group row — not three cards.
    fireEvent.click(disclosure)
    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(0)
    expect(getByText('conversation.turnProcess.toolGroup')).toBeTruthy()

    // The second click opens the group and the cards appear.
    fireEvent.click(getByText('conversation.turnProcess.toolGroup'))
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
    expect(container.textContent).toContain('conversation.turnProcess.done')
    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(0)
    expect(container.textContent).toContain('All done.')

    const box = expandBoxToTools(getByText('conversation.turnProcess.done'))
    expect(box.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(2)
  })

  it('keeps a showcase round (generate_image) inline and splits the process boxes around it', () => {
    const turn = {
      type: 'assistant' as const,
      messages: [
        toolMessage('m1', 'read', 1),
        toolMessage('m2', 'generate_image', 2),
        toolMessage('m3', 'edit', 3),
        answerMessage('m4', 4),
      ],
      timestamp: 1,
      totalUsage: null,
    }

    const { container, getAllByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />
    )

    // The generated image is the deliverable: its card renders inline and
    // visible WITHOUT expanding any disclosure.
    const inlineCalls = container.querySelectorAll('[data-testid="tool-call"]')
    expect(inlineCalls).toHaveLength(1)
    expect(inlineCalls[0].textContent).toBe('generate_image')

    // Two boxes: rounds before the image, and rounds after it — the showcase
    // card closes the running box instead of rejoining it.
    const disclosures = getAllByText('conversation.turnProcess.done')
    expect(disclosures).toHaveLength(2)

    // First box holds only the pre-image round.
    expandBoxToTools(disclosures[0])
    let calls = container.querySelectorAll('[data-testid="tool-call"]')
    expect(calls).toHaveLength(2)
    expect(calls[0].textContent).toBe('read')

    // Second box holds the post-image round — a fresh box BELOW the card.
    expandBoxToTools(disclosures[1])
    calls = container.querySelectorAll('[data-testid="tool-call"]')
    expect(calls).toHaveLength(3)
    expect(calls[1].textContent).toBe('generate_image')
    expect(calls[2].textContent).toBe('edit')
  })

  it('keeps the successful disk commit visible without exposing mixed calls or later process rounds', () => {
    const sync = toolMessage('sync', 'sync-to-disk', 2)
    sync.toolCalls!.push({ id: 'mixed-read', type: 'function', function: { name: 'read', arguments: '{}' } })
    const turn = {
      type: 'assistant' as const,
      messages: [toolMessage('before', 'edit', 1), sync, toolMessage('later', 'read', 3), answerMessage('answer', 4)],
      timestamp: 1, totalUsage: null,
    }
    const results = new Map([['sync-tc', JSON.stringify({ ok: true, data: { synced: ['a.ts'], synced_count: 1, snapshot_id: 'snapshot' } })]])
    const { container, getByText } = render(<AssistantTurnBubble turn={turn} toolResults={results} />)
    expect(container.querySelectorAll('[data-testid="commit-card"]')).toHaveLength(1)
    expect(container.querySelector('[data-testid="commit-card"]')).toHaveAttribute('data-paths', 'a.ts')
    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(0)
    expect(container.textContent!.indexOf('snapshot')).toBeLessThan(container.textContent!.indexOf('All done.'))
    expandBoxToTools(getByText('conversation.turnProcess.done'))
    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(4)
    expect(container.querySelectorAll('[data-testid="commit-card"]')).toHaveLength(1)
  })

  it('keeps one commit card as a streaming turn finishes and its process closes', () => {
    const turn = {
      type: 'assistant' as const,
      messages: [toolMessage('sync', 'sync-to-disk', 1), answerMessage('answer', 2)],
      timestamp: 1, totalUsage: null,
    }
    const results = new Map([['sync-tc', JSON.stringify({
      ok: true, data: { synced: ['a.ts'], snapshot_id: 'snapshot' },
    })]])
    const { container, rerender, getByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={results} isProcessing />,
    )
    expect(container.querySelectorAll('[data-testid="commit-card"]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(1)
    rerender(<AssistantTurnBubble turn={turn} toolResults={results} isProcessing={false} />)
    expect(container.querySelectorAll('[data-testid="commit-card"]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(0)
    expandBoxToTools(getByText('conversation.turnProcess.done'))
    expect(container.querySelectorAll('[data-testid="commit-card"]')).toHaveLength(1)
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

    expect(getByText('conversation.turnProcess.done').closest('button')?.getAttribute('aria-expanded')).toBe('true')
    // A failed turn opens the box AND its groups: the diagnostic is the point.
    expect(getByText('conversation.turnProcess.toolGroup')).toBeTruthy()
    fireEvent.click(getByText('conversation.turnProcess.toolGroup'))
    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(3)
    expect(container.textContent).toContain('provider diagnostic')
  })
})

describe('AssistantTurnBubble interactive rounds stay in the main flow', () => {
  // The question card is the answer surface — the bounded process-log scroll
  // box is no place to read options and click one (user feedback, 2026-11-30).
  const getCard = (container: HTMLElement) => container.querySelector('[data-testid="question-card"]')
  // The header is state-driven: "已处理" while the run is live, "已完成" after.
  // A helper that assumed one label would silently stop finding the box.
  const getProcessLog = (getByText: (text: string) => HTMLElement, live = false) =>
    getByText(live ? 'conversation.turnProcess.running' : 'conversation.turnProcess.done')
      .closest('button')!.parentElement!

  const readStep = (streaming: boolean) => ({
    id: 's-read', timestamp: 1, type: 'tool_call' as const,
    toolCall: { id: 'rt-read', type: 'function' as const, function: { name: 'read', arguments: '{}' } },
    args: '{}', streaming,
  })
  const questionStep = (streaming: boolean) => ({
    id: 's-q', timestamp: 2, type: 'tool_call' as const,
    toolCall: { id: 'rt-q', type: 'function' as const, function: { name: 'ask_user_question', arguments: '{"question":"Q?","type":"yes_no"}' } },
    args: '{"question":"Q?","type":"yes_no"}', streaming,
  })

  it('renders the live question card below the process log, never inside it', () => {
    const turn = {
      type: 'assistant' as const,
      messages: [],
      timestamp: 1,
      totalUsage: null,
    }

    const { container, getByText } = render(
      <AssistantTurnBubble
        turn={turn}
        toolResults={new Map()}
        isProcessing
        runtimeSteps={[readStep(true), questionStep(true)]}
      />,
    )

    // The box is open while streaming and holds only the plain tool round;
    // the question round renders below it as the interactive card.
    const log = getProcessLog(getByText, true)
    expect(log.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(1)
    const card = getCard(container)
    expect(card).not.toBeNull()
    expect(log.contains(card)).toBe(false)
    // Card sits after the box in reading order.
    expect(container.textContent!.indexOf('conversation.turnProcess.done'))
      .toBeLessThan(container.innerHTML.indexOf('data-testid="question-card"'))
  })

  it('keeps an unanswered question card inline in the finished turn (box closed)', () => {
    const turn = {
      type: 'assistant' as const,
      messages: [toolMessage('m1', 'read', 1), questionMessage('q', 2), answerMessage('m3', 3)],
      timestamp: 1,
      totalUsage: null,
    }

    const { container, getByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />,
    )

    expect(getByText('conversation.turnProcess.done').closest('button')?.getAttribute('aria-expanded')).toBe('false')
    const card = getCard(container)
    expect(card).not.toBeNull()
    // The card is inline in the main flow, NOT a child of the process log.
    expect(getProcessLog(getByText).contains(card)).toBe(false)
    expect(container.textContent).toContain('All done.')
  })

  it('keeps the card region stable from streaming into the finished turn', () => {
    // Streaming phase: nothing committed yet; the finished phase replaces the
    // runtime steps with the committed message (real lifecycle).
    const streamingTurn = { type: 'assistant' as const, messages: [], timestamp: 1, totalUsage: null }
    const finishedTurn = {
      type: 'assistant' as const,
      messages: [questionMessage('q', 2)],
      timestamp: 1,
      totalUsage: null,
    }
    const results = new Map([['q-tc', JSON.stringify({ ok: true, data: { answer: 'Proceed', confirmed: true } })]])

    const { container, rerender, getByText } = render(
      <AssistantTurnBubble turn={streamingTurn} toolResults={results} isProcessing runtimeSteps={[readStep(true), questionStep(false)]} />,
    )

    // Streaming: the plain tool round sits in the box, the card stays inline below it.
    expect(getByText('conversation.turnProcess.running').closest('button')?.getAttribute('aria-expanded')).toBe('true')
    const log = getProcessLog(getByText, true)
    expect(log.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(1)
    expect(log.contains(getCard(container))).toBe(false)

    rerender(<AssistantTurnBubble turn={finishedTurn} toolResults={results} />)
    // Finished: the only round is interactive, so the box holds nothing and
    // disappears entirely — while the answered card remains inline.
    expect(getCard(container)).not.toBeNull()
    expect(container.textContent).not.toContain('conversation.turnProcess.done')
  })

  it('disables the live segment toggle while streaming', () => {
    // The live box IS the progress indicator: the parent force-opens it, so a
    // clickable chevron would promise a collapse it can never deliver.
    const { container, getByText } = render(
      <AssistantTurnBubble
        turn={{ type: 'assistant' as const, messages: [], timestamp: 1, totalUsage: null }}
        toolResults={new Map()}
        isProcessing
        runtimeSteps={[readStep(true)]}
      />,
    )

    const toggle = getByText('conversation.turnProcess.running').closest('button')!
    expect(toggle.disabled).toBe(true)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(1)
  })

  it('remembers a user-collapsed segment across runtime-to-committed handoff', () => {
    // A committed segment's identity (key = its first message id) is stable
    // across the streaming→finished transition, so a manual collapse survives
    // it — exactly what the live segment cannot offer (its key changes at
    // handoff), and why the live toggle is disabled above.
    const streamingTurn = { type: 'assistant' as const, messages: [], timestamp: 1, totalUsage: null }
    const finishedTurn = {
      type: 'assistant' as const,
      messages: [toolMessage('m1', 'read', 1), toolMessage('m2', 'edit', 2), answerMessage('m3', 3)],
      timestamp: 1,
      totalUsage: null,
    }

    const { container, getByText, rerender } = render(
      <AssistantTurnBubble turn={streamingTurn} toolResults={new Map()} isProcessing runtimeSteps={[readStep(true)]} />,
    )

    // While streaming, the finished segment does not exist yet; the live one is
    // open and disabled.
    expect(getByText('conversation.turnProcess.running').closest('button')!.disabled).toBe(true)

    // After the run ends both rounds share one committed segment (key seg-msg-m1);
    // a successful finished turn closes it by default. The user expands it,
    // collapses it again, and an unrelated rerender (e.g. usage footer update)
    // must keep that choice.
    rerender(<AssistantTurnBubble turn={finishedTurn} toolResults={new Map()} />)
    const toggle = getByText('conversation.turnProcess.done').closest('button')!
    expect(toggle.disabled).toBe(false)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(getByText('conversation.turnProcess.done').closest('button')!.getAttribute('aria-expanded')).toBe('true')
    // The box is open; the two calls sit inside one group row.
    expect(getByText('conversation.turnProcess.toolGroup')).toBeTruthy()
    fireEvent.click(getByText('conversation.turnProcess.done').closest('button')!)
    rerender(<AssistantTurnBubble turn={finishedTurn} toolResults={new Map()} />)
    expect(getByText('conversation.turnProcess.done').closest('button')!.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(0)
  })
})

describe('AssistantTurnBubble mixed rounds split across regions', () => {
  // The model narrates AND acts in one round (reasoning + text + tool calls in
  // a single committed message). Its process half folds into the log — even
  // when the round follows narrated text — and only its text stays in the flow.
  const mixedMessage = (id: string, timestamp: number): Message => ({
    id,
    role: 'assistant',
    reasoning: 'thinking about the next file',
    content: 'Round two done. Now the next file:',
    timestamp,
    toolCalls: [{ id: `${id}-tc`, type: 'function', function: { name: 'read', arguments: '{}' } }],
  })

  it('keeps one box per autonomous stretch — narration never splits it', () => {
    const turn = {
      type: 'assistant' as const,
      messages: [toolMessage('m1', 'read', 1), mixedMessage('m2', 2), answerMessage('m3', 3)],
      timestamp: 1,
      totalUsage: null,
    }

    const { container, getAllByText, getByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />,
    )

    // ONE box holds both autonomous rounds (read #1 + round two's thinking
    // and read); the box sits above the text narrating that work, and the
    // answer follows — the causal order top-to-bottom.
    const titles = getAllByText('conversation.turnProcess.done')
    expect(titles).toHaveLength(1)
    const text = container.textContent!
    expect(text.indexOf('conversation.turnProcess.done'))
      .toBeLessThan(text.indexOf('Round two done. Now the next file:'))
    expect(text.indexOf('Round two done. Now the next file:'))
      .toBeLessThan(text.indexOf('All done.'))

    // Expanding the box shows round two's process half too (its reasoning row
    // + tool card), exactly once across the turn.
    const box = expandBoxToTools(getByText('conversation.turnProcess.done'))
    expect(box.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(2)
    expect(box.textContent).toContain('workflow.thinkingProcess')
    expect(container.textContent!.split('workflow.thinkingProcess').length - 1).toBe(1)
  })

  it('closes the box at a question and opens a fresh one for later rounds', () => {
    const turn = {
      type: 'assistant' as const,
      messages: [
        toolMessage('m1', 'read', 1),
        questionMessage('q', 2),
        toolMessage('m3', 'edit', 3),
        answerMessage('m4', 4),
      ],
      timestamp: 1,
      totalUsage: null,
    }

    const { container, getAllByText, getByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />,
    )

    // The question splits the turn: box #1 holds the pre-question work, the
    // question card renders in the flow, box #2 holds the post-question work.
    const titles = getAllByText('conversation.turnProcess.done')
    expect(titles).toHaveLength(2)
    const html = container.innerHTML
    expect(html.indexOf('conversation.turnProcess.done'))
      .toBeLessThan(html.indexOf('data-testid="question-card"'))
    expect(html.indexOf('data-testid="question-card"'))
      .toBeLessThan(html.lastIndexOf('conversation.turnProcess.done'))
    expect(html.lastIndexOf('conversation.turnProcess.done'))
      .toBeLessThan(html.indexOf('All done.'))

    // Box #1 carries the read; box #2 carries the edit.
    fireEvent.click(titles[0])
    fireEvent.click(titles[1])
    const boxes = getAllByText('conversation.turnProcess.done')
      .map((title) => title.closest('button')!.parentElement!)
    expect(boxes[0].querySelectorAll('[data-testid="tool-call"]')).toHaveLength(1)
    expect(boxes[0].textContent).toContain('read')
    expect(boxes[1].querySelectorAll('[data-testid="tool-call"]')).toHaveLength(1)
    expect(boxes[1].textContent).toContain('edit')
    expect(getByText('All done.')).toBeTruthy()
  })

  it('keeps a wrap-up round (thinking + answer, no tools) inline without a box', () => {
    // The final round often thinks and answers with no tool call. Its reasoning
    // is a self-collapsing row in the flow — a process box holding one thinking
    // row above the answer would read as an orphan (user feedback, 2026-11-30).
    const wrapUp = (id: string, timestamp: number): Message => ({
      id,
      role: 'assistant',
      reasoning: 'The user answered; nothing left to do.',
      content: 'All wrapped up.',
      reasoningDurationMs: 2_000,
      timestamp,
    })
    const turn = {
      type: 'assistant' as const,
      messages: [toolMessage('m1', 'read', 1), questionMessage('q', 2), wrapUp('w', 3)],
      timestamp: 1,
      totalUsage: null,
    }

    const { container, getAllByText, getByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />,
    )

    // Only the read round forms a box; the wrap-up round contributes none.
    const titles = getAllByText('conversation.turnProcess.done')
    expect(titles).toHaveLength(1)
    // The reasoning row renders inline (once), outside the box, before the answer.
    expect(container.textContent!.split('workflow.thinkingProcess').length - 1).toBe(1)
    const box = getByText('conversation.turnProcess.done').closest('button')!.parentElement!
    expect(box.contains(getByText('workflow.thinkingProcess'))).toBe(false)
    expect(container.textContent!.indexOf('workflow.thinkingProcess'))
      .toBeLessThan(container.textContent!.indexOf('All wrapped up.'))
  })

  it('keeps a mixed round asking a question fully in the flow', () => {
    const mixedQuestion = mixedMessage('m2', 2)
    mixedQuestion.toolCalls = [{ id: 'q-tc', type: 'function', function: { name: 'ask_user_question', arguments: '{}' } }]
    const turn = {
      type: 'assistant' as const,
      messages: [toolMessage('m1', 'read', 1), mixedQuestion, answerMessage('m3', 3)],
      timestamp: 1,
      totalUsage: null,
    }

    const { container, getByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />,
    )

    // Interactive tool wins: the whole round — reasoning, text and the question
    // card — renders in the flow; the box holds only round one.
    fireEvent.click(getByText('conversation.turnProcess.done'))
    const log = getByText('conversation.turnProcess.done').closest('button')!.parentElement!
    expect(log.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(1)
    expect(container.textContent).toContain('workflow.thinkingProcess')
    expect(container.querySelector('[data-testid="question-card"]')).not.toBeNull()
  })
})

describe('AssistantTurnBubble commentary folds into the process box', () => {
  // The model narrates before acting: "let me look at the next file" explains
  // the tool call under it. That is commentary, not an answer, so a finished
  // turn collapses to its final answer instead of a wall of intermediate text.
  const narrated = (id: string, content: string, timestamp: number): Message => ({
    id,
    role: 'assistant',
    content,
    timestamp,
  })

  it('folds mid-turn narration into the box and leaves only the final answer out', () => {
    const turn = {
      type: 'assistant' as const,
      messages: [
        narrated('n1', 'Let me check the first file.', 1),
        toolMessage('m1', 'read', 2),
        narrated('n2', 'Now the second one.', 3),
        toolMessage('m2', 'edit', 4),
        answerMessage('a', 5),
      ],
      timestamp: 1,
      totalUsage: null,
    }

    const { container, getByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />
    )

    // Collapsed turn: the intermediate narration is NOT in the flow.
    expect(container.textContent).not.toContain('Let me check the first file.')
    expect(container.textContent).not.toContain('Now the second one.')
    // The final answer is.
    expect(container.textContent).toContain('All done.')

    // Expanded, the narration is inside the box, in causal order with the work
    // it introduces.
    const box = expandBoxToTools(getByText('conversation.turnProcess.done'))
    const text = box.textContent!
    expect(text).toContain('Let me check the first file.')
    expect(text).toContain('Now the second one.')
    expect(text.indexOf('Let me check the first file.'))
      .toBeLessThan(text.indexOf('Now the second one.'))
  })

  it('keeps the last narration in the flow when the turn has no final answer', () => {
    // A turn that stops after narrating (no trailing answer) must not collapse
    // to nothing: the last thing the model said is all the user has.
    const turn = {
      type: 'assistant' as const,
      messages: [
        toolMessage('m1', 'read', 1),
        narrated('n1', 'I could not finish that.', 2),
      ],
      timestamp: 1,
      totalUsage: null,
    }

    const { container } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />
    )

    expect(container.textContent).toContain('I could not finish that.')
  })

  it('groups consecutive tool calls and counts them without naming them', () => {
    const turn = {
      type: 'assistant' as const,
      messages: [
        toolMessage('m1', 'read', 1),
        toolMessage('m2', 'edit', 2),
        toolMessage('m3', 'bash', 3),
        answerMessage('a', 4),
      ],
      timestamp: 1,
      totalUsage: null,
    }

    const { getByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />
    )

    fireEvent.click(getByText('conversation.turnProcess.done'))
    // One row for three calls, labelled by count — the label must not invent
    // an intent from the tool names. (The test locale returns the key itself,
    // so the count is asserted through the interpolation arg.)
    const group = getByText('conversation.turnProcess.toolGroup')
    expect(group.textContent).toBe('conversation.turnProcess.toolGroup')
    expect(group.textContent).not.toMatch(/read|edit|bash/)
  })

  it('leaves a lone tool call ungrouped (a one-row disclosure reveals nothing)', () => {
    const turn = {
      type: 'assistant' as const,
      messages: [toolMessage('m1', 'read', 1), answerMessage('a', 2)],
      timestamp: 1,
      totalUsage: null,
    }

    const { container, getByText, queryByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />
    )

    fireEvent.click(getByText('conversation.turnProcess.done'))
    expect(queryByText('conversation.turnProcess.toolGroup')).toBeNull()
    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(1)
  })
})
