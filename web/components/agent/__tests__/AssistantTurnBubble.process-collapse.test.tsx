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
  RunChangesCard: ({ snapshotId, syncedPaths }: { snapshotId: string; syncedPaths?: string[] }) => (
    <div data-testid="commit-card" data-paths={syncedPaths?.join(',')}>
      {snapshotId}
    </div>
  ),
}))

vi.mock('../ToolCallDisplay', () => ({
  ToolCallDisplay: ({
    toolCall,
    result,
    hideCommitCard,
  }: {
    toolCall: ToolCall
    result?: string
    hideCommitCard?: boolean
  }) => (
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
  toolCalls: [
    {
      id: `${id}-tc`,
      type: 'function',
      function: { name: 'ask_user_question', arguments: '{"question":"Q?","type":"yes_no"}' },
    },
  ],
})

afterEach(() => cleanup())

/**
 * Every key `ProcessDisclosure` can render as its header marker. Asserting on
 * one key at a time let a wrong classification slip through: a healthy segment
 * mislabeled `empty` rendered `emptyTurn` while the test only checked `failed`.
 */
const MARKER_KEYS = [
  'conversation.turnProcess.failed',
  'conversation.error.emptyTurn',
  'conversation.error.aborted',
] as const

const markerIn = (node: Element | null): string[] =>
  MARKER_KEYS.filter((key) => (node?.textContent ?? '').includes(key))

/**
 * Open a process box to its tool cards.
 *
 * The box is the only disclosure now: tool calls render directly inside it, so
 * one click reaches the cards. (Consecutive calls used to fold into a
 * ToolCallGroup row, which made this two clicks — that level was removed.)
 */
function expandBoxToTools(disclosure: HTMLElement) {
  fireEvent.click(disclosure)
  return disclosure.closest('button')!.parentElement!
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

    const { container, getByText, queryByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />
    )

    // The answer stays visible; the three rounds are gone from the stream.
    expect(container.textContent).toContain('All done.')
    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(0)

    const disclosure = getByText('conversation.turnProcess.done')
    expect(disclosure.closest('button')?.getAttribute('aria-expanded')).toBe('false')

    // One click opens the box and the three calls appear — no intermediate
    // group row to open first.
    fireEvent.click(disclosure)
    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(3)
    expect(queryByText('conversation.turnProcess.toolGroup')).toBeNull()
  })

  it('puts even a two-round turn in the same container (nothing moves into a box later)', () => {
    const turn = {
      type: 'assistant' as const,
      messages: [
        toolMessage('m1', 'read', 1),
        toolMessage('m2', 'edit', 2),
        answerMessage('m3', 3),
      ],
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
    sync.toolCalls!.push({
      id: 'mixed-read',
      type: 'function',
      function: { name: 'read', arguments: '{}' },
    })
    const turn = {
      type: 'assistant' as const,
      messages: [
        toolMessage('before', 'edit', 1),
        sync,
        toolMessage('later', 'read', 3),
        answerMessage('answer', 4),
      ],
      timestamp: 1,
      totalUsage: null,
    }
    const results = new Map([
      [
        'sync-tc',
        JSON.stringify({
          ok: true,
          data: { synced: ['a.ts'], synced_count: 1, snapshot_id: 'snapshot' },
        }),
      ],
    ])
    const { container, getByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={results} />
    )
    expect(container.querySelectorAll('[data-testid="commit-card"]')).toHaveLength(1)
    expect(container.querySelector('[data-testid="commit-card"]')).toHaveAttribute(
      'data-paths',
      'a.ts'
    )
    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(0)
    expect(container.textContent!.indexOf('snapshot')).toBeLessThan(
      container.textContent!.indexOf('All done.')
    )
    expandBoxToTools(getByText('conversation.turnProcess.done'))
    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(4)
    expect(container.querySelectorAll('[data-testid="commit-card"]')).toHaveLength(1)
  })

  it('keeps one commit card as a streaming turn finishes and its process closes', () => {
    const turn = {
      type: 'assistant' as const,
      messages: [toolMessage('sync', 'sync-to-disk', 1), answerMessage('answer', 2)],
      timestamp: 1,
      totalUsage: null,
    }
    const results = new Map([
      [
        'sync-tc',
        JSON.stringify({
          ok: true,
          data: { synced: ['a.ts'], snapshot_id: 'snapshot' },
        }),
      ],
    ])
    const { container, rerender, getByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={results} isProcessing />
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

    expect(
      getByText('conversation.turnProcess.done').closest('button')?.getAttribute('aria-expanded')
    ).toBe('true')
    // A failed turn opens the box outright: the diagnostic is the point, and
    // the calls sit directly inside it.
    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(3)
    expect(container.textContent).toContain('provider diagnostic')
  })

  it('keeps the failure marker visible when the log is collapsed', () => {
    // A failure-status round is folded into the process segment whenever later
    // work exists (segmentTurnTimeline), so its status text lives INSIDE the
    // collapsible body. Without a header marker, collapsing the box left the
    // turn with no failure signal at all — which is why the old design wrapped
    // the whole container in an amber ring. The marker replaces that ring.
    const turn = {
      type: 'assistant' as const,
      messages: [
        {
          id: 'e1',
          role: 'assistant' as const,
          content: null,
          kind: 'error' as const,
          errorMessage: 'provider diagnostic',
          timestamp: 1,
        },
        toolMessage('m2', 'read', 2),
        toolMessage('m3', 'edit', 3),
      ],
      timestamp: 1,
      totalUsage: null,
    }

    const { container, getByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />
    )

    // Failed turns open by default; collapse it to reach the state most
    // finished turns are actually in.
    const header = getByText('conversation.turnProcess.done').closest('button')!
    fireEvent.click(header)
    expect(header.getAttribute('aria-expanded')).toBe('false')

    // Assert INSIDE the header, not container.textContent: the collapsed body
    // stays in the DOM (just not rendered), so a textContent check would pass
    // even if the marker were hidden with it — the exact regression this test
    // exists to catch.
    expect(markerIn(header)).toEqual(['conversation.turnProcess.failed'])
    expect(container.textContent).not.toContain('provider diagnostic')
  })

  it('marks only the segment that holds the failure', () => {
    // A question card splits a turn into two boxes. The failure sits in the
    // FIRST one; the second resumed after the user answered and succeeded. A
    // turn-wide flag labeled both "Failed", so the healthy box accused work
    // that had gone fine.
    const turn = {
      type: 'assistant' as const,
      messages: [
        {
          id: 'e1',
          role: 'assistant' as const,
          content: null,
          kind: 'error' as const,
          errorMessage: 'provider diagnostic',
          timestamp: 1,
        },
        toolMessage('m2', 'read', 2),
        questionMessage('q3', 3),
        toolMessage('m4', 'edit', 4),
      ],
      timestamp: 1,
      totalUsage: null,
    }

    const { container, getByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />
    )

    // Two boxes: the first ("done") and the continuation opened after the
    // user answered the question card, whose header says "continued".
    const first = getByText('conversation.turnProcess.done').closest('button')!
    const second = getByText('conversation.turnProcess.continued').closest('button')!
    expect(markerIn(first)).toEqual(['conversation.turnProcess.failed'])
    expect(markerIn(second)).toEqual([])
    // Exactly one marker in the whole turn, not one per box.
    expect(container.textContent!.match(/conversation\.turnProcess\.failed/g)).toHaveLength(1)
  })

  it('does not label a user cancellation as a failure', () => {
    // `aborted` is the user pressing Stop. The narrative already says
    // "Generation stopped"; repeating it as "Failed" reports the user's own
    // action back to them as an error.
    const turn = {
      type: 'assistant' as const,
      messages: [
        {
          id: 'a1',
          role: 'assistant' as const,
          content: null,
          kind: 'aborted' as const,
          timestamp: 1,
        },
        toolMessage('m2', 'read', 2),
      ],
      timestamp: 1,
      totalUsage: null,
    }

    const { container, getByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />
    )

    // An incomplete turn opens by default so the folded status text is
    // reachable — but the HEADER must not call a cancellation a failure. It
    // gets its OWN marker instead: the folded "Generation stopped" text is
    // inside the collapsible body, so collapsing would otherwise hide it.
    const header = getByText('conversation.turnProcess.done').closest('button')!
    expect(header.getAttribute('aria-expanded')).toBe('true')
    expect(markerIn(header)).toEqual(['conversation.error.aborted'])
    expect(container.textContent).not.toContain('conversation.turnProcess.failed')
    // The cancellation still reaches the user through the narrative status.
    expect(container.textContent).toContain('conversation.error.aborted')
  })

  it('keeps the marker when a MIXED round folds both halves into the box', () => {
    // A mixed round (text + tool calls) whose text is commentary: when later
    // work follows, segmentTurnTimeline puts BOTH halves in the same box. The
    // narrative half renders the status text, so it lands INSIDE the box and
    // collapsing hides it. Skipping split halves in the status scan left the
    // header blank here — the exact case this test pins.
    const turn = {
      type: 'assistant' as const,
      messages: [
        {
          id: 'm1',
          role: 'assistant' as const,
          content: 'Now let me try the next file.',
          kind: 'error' as const,
          errorMessage: 'provider diagnostic',
          timestamp: 1,
          toolCalls: [
            { id: 'm1-tc', type: 'function' as const, function: { name: 'read', arguments: '{}' } },
          ],
        },
        toolMessage('m2', 'edit', 2),
      ],
      timestamp: 1,
      totalUsage: null,
    }

    const { getByText } = render(<AssistantTurnBubble turn={turn} toolResults={new Map()} />)

    const header = getByText('conversation.turnProcess.done').closest('button')!
    fireEvent.click(header)
    expect(header.getAttribute('aria-expanded')).toBe('false')
    // Readable while collapsed, which is the whole point of the marker.
    expect(markerIn(header)).toEqual(['conversation.turnProcess.failed'])
  })

  it('shows no failure marker on a turn that did not fail', () => {
    const turn = {
      type: 'assistant' as const,
      messages: [toolMessage('m1', 'read', 1), answerMessage('All done.', 2)],
      timestamp: 1,
      totalUsage: null,
    }
    const { container } = render(<AssistantTurnBubble turn={turn} toolResults={new Map()} />)
    expect(markerIn(container)).toEqual([])
  })
})

describe('AssistantTurnBubble interactive rounds stay in the main flow', () => {
  // The question card is the answer surface — the bounded process-log scroll
  // box is no place to read options and click one (user feedback, 2026-11-30).
  const getCard = (container: HTMLElement) =>
    container.querySelector('[data-testid="question-card"]')
  // The header is state-driven: "已处理" while the run is live, "已完成" after.
  // A helper that assumed one label would silently stop finding the box.
  const getProcessLog = (getByText: (text: string) => HTMLElement, live = false) =>
    getByText(live ? 'conversation.turnProcess.running' : 'conversation.turnProcess.done').closest(
      'button'
    )!.parentElement!

  const readStep = (streaming: boolean) => ({
    id: 's-read',
    timestamp: 1,
    type: 'tool_call' as const,
    toolCall: {
      id: 'rt-read',
      type: 'function' as const,
      function: { name: 'read', arguments: '{}' },
    },
    args: '{}',
    streaming,
  })
  const questionStep = (streaming: boolean) => ({
    id: 's-q',
    timestamp: 2,
    type: 'tool_call' as const,
    toolCall: {
      id: 'rt-q',
      type: 'function' as const,
      function: { name: 'ask_user_question', arguments: '{"question":"Q?","type":"yes_no"}' },
    },
    args: '{"question":"Q?","type":"yes_no"}',
    streaming,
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
      />
    )

    // The box is open while streaming and holds only the plain tool round;
    // the question round renders below it as the interactive card.
    const log = getProcessLog(getByText, true)
    expect(log.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(1)
    const card = getCard(container)
    expect(card).not.toBeNull()
    expect(log.contains(card)).toBe(false)
    // Card sits after the box in reading order.
    expect(container.textContent!.indexOf('conversation.turnProcess.done')).toBeLessThan(
      container.innerHTML.indexOf('data-testid="question-card"')
    )
  })

  it('keeps an unanswered question card inline in the finished turn (box closed)', () => {
    const turn = {
      type: 'assistant' as const,
      messages: [toolMessage('m1', 'read', 1), questionMessage('q', 2), answerMessage('m3', 3)],
      timestamp: 1,
      totalUsage: null,
    }

    const { container, getByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />
    )

    expect(
      getByText('conversation.turnProcess.done').closest('button')?.getAttribute('aria-expanded')
    ).toBe('false')
    const card = getCard(container)
    expect(card).not.toBeNull()
    // The card is inline in the main flow, NOT a child of the process log.
    expect(getProcessLog(getByText).contains(card)).toBe(false)
    expect(container.textContent).toContain('All done.')
  })

  it('keeps the card region stable from streaming into the finished turn', () => {
    // Streaming phase: nothing committed yet; the finished phase replaces the
    // runtime steps with the committed message (real lifecycle).
    const streamingTurn = {
      type: 'assistant' as const,
      messages: [],
      timestamp: 1,
      totalUsage: null,
    }
    const finishedTurn = {
      type: 'assistant' as const,
      messages: [questionMessage('q', 2)],
      timestamp: 1,
      totalUsage: null,
    }
    const results = new Map([
      ['q-tc', JSON.stringify({ ok: true, data: { answer: 'Proceed', confirmed: true } })],
    ])

    const { container, rerender, getByText } = render(
      <AssistantTurnBubble
        turn={streamingTurn}
        toolResults={results}
        isProcessing
        runtimeSteps={[readStep(true), questionStep(false)]}
      />
    )

    // Streaming: the plain tool round sits in the box, the card stays inline below it.
    expect(
      getByText('conversation.turnProcess.running').closest('button')?.getAttribute('aria-expanded')
    ).toBe('true')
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
      />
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
    const streamingTurn = {
      type: 'assistant' as const,
      messages: [],
      timestamp: 1,
      totalUsage: null,
    }
    const finishedTurn = {
      type: 'assistant' as const,
      messages: [
        toolMessage('m1', 'read', 1),
        toolMessage('m2', 'edit', 2),
        answerMessage('m3', 3),
      ],
      timestamp: 1,
      totalUsage: null,
    }

    const { container, getByText, rerender } = render(
      <AssistantTurnBubble
        turn={streamingTurn}
        toolResults={new Map()}
        isProcessing
        runtimeSteps={[readStep(true)]}
      />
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
    expect(
      getByText('conversation.turnProcess.done').closest('button')!.getAttribute('aria-expanded')
    ).toBe('true')
    // The box is open; the calls sit directly inside it.
    expect(container.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(2)
    fireEvent.click(getByText('conversation.turnProcess.done').closest('button')!)
    rerender(<AssistantTurnBubble turn={finishedTurn} toolResults={new Map()} />)
    expect(
      getByText('conversation.turnProcess.done').closest('button')!.getAttribute('aria-expanded')
    ).toBe('false')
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
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />
    )

    // ONE box holds both autonomous rounds (read #1 + round two's thinking
    // and read); the box sits above the text narrating that work, and the
    // answer follows — the causal order top-to-bottom.
    const titles = getAllByText('conversation.turnProcess.done')
    expect(titles).toHaveLength(1)
    const text = container.textContent!
    expect(text.indexOf('conversation.turnProcess.done')).toBeLessThan(
      text.indexOf('Round two done. Now the next file:')
    )
    expect(text.indexOf('Round two done. Now the next file:')).toBeLessThan(
      text.indexOf('All done.')
    )

    // Expanding the box shows round two's process half too (its reasoning row
    // + tool card), exactly once across the turn.
    const box = expandBoxToTools(getByText('conversation.turnProcess.done'))
    expect(box.querySelectorAll('[data-testid="tool-call"]')).toHaveLength(2)
    expect(box.textContent).toContain('workflow.thinkingProcess')
    expect(container.textContent!.split('workflow.thinkingProcess').length - 1).toBe(1)
  })

  it('closes the box at a question and opens a continuation box for later rounds', () => {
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

    const { container, getByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />
    )

    // The question splits the turn: box #1 holds the pre-question work, the
    // question card renders in the flow, box #2 holds the post-question work.
    // Box #2 is a CONTINUATION of the same turn, so its header says "继续处理"
    // rather than a second "已完成" — two "Done" headers would read as two
    // finished tasks when it is one turn the user interrupted.
    const firstTitle = getByText('conversation.turnProcess.done')
    const continuationTitle = getByText('conversation.turnProcess.continued')
    expect(firstTitle).toBeTruthy()
    expect(continuationTitle).toBeTruthy()

    const html = container.innerHTML
    expect(html.indexOf('conversation.turnProcess.done')).toBeLessThan(
      html.indexOf('data-testid="question-card"')
    )
    expect(html.indexOf('data-testid="question-card"')).toBeLessThan(
      html.indexOf('conversation.turnProcess.continued')
    )
    expect(html.indexOf('conversation.turnProcess.continued')).toBeLessThan(
      html.indexOf('All done.')
    )

    // Box #1 carries the read; the continuation box carries the edit.
    fireEvent.click(firstTitle)
    fireEvent.click(continuationTitle)
    const boxes = [
      firstTitle.closest('button')!.parentElement!,
      continuationTitle.closest('button')!.parentElement!,
    ]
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
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />
    )

    // Only the read round forms a box; the wrap-up round contributes none.
    const titles = getAllByText('conversation.turnProcess.done')
    expect(titles).toHaveLength(1)
    // The reasoning row renders inline (once), outside the box, before the answer.
    expect(container.textContent!.split('workflow.thinkingProcess').length - 1).toBe(1)
    const box = getByText('conversation.turnProcess.done').closest('button')!.parentElement!
    expect(box.contains(getByText('workflow.thinkingProcess'))).toBe(false)
    expect(container.textContent!.indexOf('workflow.thinkingProcess')).toBeLessThan(
      container.textContent!.indexOf('All wrapped up.')
    )
  })

  it('keeps a mixed round asking a question fully in the flow', () => {
    const mixedQuestion = mixedMessage('m2', 2)
    mixedQuestion.toolCalls = [
      { id: 'q-tc', type: 'function', function: { name: 'ask_user_question', arguments: '{}' } },
    ]
    const turn = {
      type: 'assistant' as const,
      messages: [toolMessage('m1', 'read', 1), mixedQuestion, answerMessage('m3', 3)],
      timestamp: 1,
      totalUsage: null,
    }

    const { container, getByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />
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
    expect(text.indexOf('Let me check the first file.')).toBeLessThan(
      text.indexOf('Now the second one.')
    )
  })

  it('keeps the last narration in the flow when the turn has no final answer', () => {
    // A turn that stops after narrating (no trailing answer) must not collapse
    // to nothing: the last thing the model said is all the user has.
    const turn = {
      type: 'assistant' as const,
      messages: [toolMessage('m1', 'read', 1), narrated('n1', 'I could not finish that.', 2)],
      timestamp: 1,
      totalUsage: null,
    }

    const { container } = render(<AssistantTurnBubble turn={turn} toolResults={new Map()} />)

    expect(container.textContent).toContain('I could not finish that.')
  })

  it('renders consecutive tool calls as individual rows, not a count-only group', () => {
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

    const { container, getByText, queryByText } = render(
      <AssistantTurnBubble turn={turn} toolResults={new Map()} />
    )

    fireEvent.click(getByText('conversation.turnProcess.done'))
    // Every call renders its own row, named by the tool itself — there is no
    // count-only group row in between.
    expect(queryByText('conversation.turnProcess.toolGroup')).toBeNull()
    const cards = container.querySelectorAll('[data-testid="tool-call"]')
    expect(cards).toHaveLength(3)
    expect(Array.from(cards).map((c) => c.textContent)).toEqual(['read', 'edit', 'bash'])
  })

  it('renders a lone tool call as a single row', () => {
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
