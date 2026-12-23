import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// The component gates on side-panel mode, which is captured at module load
// from a module-level binding id. Mock the module so the gate is open and the
// binding is non-null.
const fetchBoundPageContext = vi.fn()

vi.mock('@/agent/workspace-assistant-context', () => ({
  isSidePanelMode: () => true,
  getSidePanelBindingId: () => 'test_binding',
}))

vi.mock('@/i18n', () => ({
  useT: () => (key: string) => key,
}))

// The bridge is read off globalThis at call time, so a plain assignment works.
function installBridge(ctx: unknown) {
  fetchBoundPageContext.mockResolvedValue(ctx)
  ;(globalThis as unknown as { __agentWeb?: unknown }).__agentWeb = {
    fetchBoundPageContext,
  }
}

describe('ActiveTabIndicator summarize action', () => {
  beforeEach(async () => {
    fetchBoundPageContext.mockReset()
    // The followed-tab reader is a module-level singleton shared across
    // consumers; without this reset a previous test's reading (and its poller)
    // would leak into the next one.
    const { __resetFollowedTabForTests } = await import('../useFollowedTab')
    __resetFollowedTabForTests()
  })

  afterEach(() => {
    delete (globalThis as unknown as { __agentWeb?: unknown }).__agentWeb
  })

  it('renders a summarize button once the page title is known, and reports the page', async () => {
    installBridge({ url: 'https://example.com/a', title: '示例文章', selectedText: '选中的一段' })
    const onSummarize = vi.fn()
    const { ActiveTabIndicator } = await import('../ActiveTabIndicator')

    render(<ActiveTabIndicator onSummarize={onSummarize} />)

    // Title arrives via the poller.
    await waitFor(() => expect(screen.getByText('示例文章')).toBeTruthy())

    const button = screen.getByRole('button', { name: 'conversation.contextBar.summarizePage' })
    await userEvent.click(button)

    expect(onSummarize).toHaveBeenCalledWith({
      title: '示例文章',
      selectedText: '选中的一段',
    })
  })

  it('labels the summarize button with a tooltip, not just an aria-label', async () => {
    installBridge({ url: 'https://example.com/a', title: '示例文章', selectedText: '' })
    const { ActiveTabIndicator } = await import('../ActiveTabIndicator')

    render(<ActiveTabIndicator onSummarize={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('示例文章')).toBeTruthy())

    const button = screen.getByRole('button', { name: 'conversation.contextBar.summarizePage' })
    await userEvent.hover(button)

    // The visible hint must exist — an aria-label alone gives a sighted user
    // no way to discover what the icon does.
    const hints = await screen.findAllByText('conversation.contextBar.summarizePage')
    expect(hints.length).toBeGreaterThan(0)
  })

  it('hides the button when no summarize handler is wired', async () => {
    installBridge({ url: 'https://example.com/a', title: '示例文章', selectedText: '' })
    const { ActiveTabIndicator } = await import('../ActiveTabIndicator')

    render(<ActiveTabIndicator />)

    await waitFor(() => expect(screen.getByText('示例文章')).toBeTruthy())
    expect(
      screen.queryByRole('button', { name: 'conversation.contextBar.summarizePage' })
    ).toBeNull()
  })

  it('keeps the button out while the title is still unknown', async () => {
    // Bridge never resolves → display stays null.
    fetchBoundPageContext.mockReturnValue(new Promise(() => {}))
    ;(globalThis as unknown as { __agentWeb?: unknown }).__agentWeb = { fetchBoundPageContext }
    const { ActiveTabIndicator } = await import('../ActiveTabIndicator')

    render(<ActiveTabIndicator onSummarize={vi.fn()} />)

    expect(
      screen.queryByRole('button', { name: 'conversation.contextBar.summarizePage' })
    ).toBeNull()
  })
})
