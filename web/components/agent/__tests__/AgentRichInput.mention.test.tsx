/**
 * Contract tests for AgentRichInputHandle.insertMention — the API behind the
 * sidebar root-row "reference in chat" action.
 *
 * Contract under test: insertMention merges a `#` reference chip (fileMention
 * node) into the composer, leaves an existing draft intact, and emits it as
 * `#path` in the plain text the model receives.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useRef, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { AgentRichInput, type AgentRichInputHandle } from '../AgentRichInput'

vi.mock('@/store/asset.store', () => ({
  useAssetStore: Object.assign((selector?: (s: unknown) => unknown) => selector?.({}) ?? {}, {
    getState: () => ({ clearAll: vi.fn() }),
  }),
}))

vi.mock('@/services/ocr.service', () => ({
  isOcrCompatibleImage: () => false,
  fileToBase64: vi.fn(async () => ''),
}))

vi.mock('@/i18n', () => ({
  useT: () => (key: string) => key,
}))

vi.mock('@creatorweave/ui', () => ({
  TooltipProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children?: ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children?: ReactNode }) => <>{children}</>,
}))

const { tiptapExtensionStub } = vi.hoisted(() => ({
  tiptapExtensionStub: () => ({ configure: () => ({}) }),
}))

// FileMention stays REAL here — the test asserts the chip is a real node.
vi.mock('../SlashCommandExtension', () => ({
  SlashCommandExtension: tiptapExtensionStub(),
}))

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), dismiss: vi.fn() }) }))

type ChangeHandler = (value: { text: string; mentionedAgentIds: string[] }) => void

/** Harness exposing trigger buttons so tests can drive the imperative handle. */
function Harness({ onChange }: { onChange: ChangeHandler }) {
  const ref = useRef<AgentRichInputHandle>(null)
  const noop = useRef(vi.fn())
  return (
    <>
      <AgentRichInput
        ref={ref}
        placeholder="test"
        agents={[]}
        activeAgentId={null}
        allAgents={[]}
        onSetActiveAgent={async () => {}}
        onCreateAgent={async () => null}
        onDeleteAgent={async () => true}
        onChange={onChange}
        onSubmit={noop.current}
        // The fileMention node extension is registered only when the host can
        // search files — both real hosts (ConversationView, WelcomeScreen) pass it.
        onSearchFiles={async () => []}
      />
      <button type="button" onClick={() => ref.current?.setText('My take:')}>
        seed
      </button>
      <button
        type="button"
        onClick={() => ref.current?.insertMention({ path: '我的坚果云', name: '我的坚果云' })}
      >
        mention
      </button>
      <button type="button" onClick={() => ref.current?.insertMention({ path: '' })}>
        emptyMention
      </button>
    </>
  )
}

async function mountHarness(onChange: ChangeHandler) {
  const { container } = render(<Harness onChange={onChange} />)
  // immediatelyRender:false — the editor instance arrives after first paint.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
  return container
}

describe('AgentRichInputHandle.insertMention', () => {
  it('inserts a # reference chip and emits it as plain #path text', async () => {
    const onChange = vi.fn()
    const container = await mountHarness(onChange)

    fireEvent.click(screen.getByText('mention'))

    await waitFor(() => {
      const last = onChange.mock.lastCall?.[0] as { text: string; mentionedAgentIds: string[] }
      expect(last.text.trim()).toBe('#我的坚果云')
      expect(last.mentionedAgentIds).toEqual([])
    })
    // A real fileMention node (chip), not raw "#..." text.
    expect(container.querySelector('[data-file-mention]')).not.toBeNull()
  })

  it('keeps the existing draft and appends the reference after it', async () => {
    const onChange = vi.fn()
    await mountHarness(onChange)

    fireEvent.click(screen.getByText('seed'))
    fireEvent.click(screen.getByText('mention'))

    await waitFor(() => {
      const text = onChange.mock.lastCall?.[0].text as string
      expect(text).toContain('My take:')
      expect(text).toContain('#我的坚果云')
    })
  })

  it('ignores an empty path', async () => {
    const onChange = vi.fn()
    await mountHarness(onChange)
    onChange.mockClear()

    fireEvent.click(screen.getByText('emptyMention'))

    expect(onChange).not.toHaveBeenCalled()
  })
})
