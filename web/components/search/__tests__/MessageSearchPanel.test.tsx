/**
 * Tests for MessageSearchPanel — the Discord-style global message search pane.
 *
 * The search service is mocked; we assert the wiring the feature promises:
 * - the debounced query is parsed (filters reach the service, not the LIKE text),
 * - results render a snippet with the match highlighted,
 * - clicking / pressing Enter on a result hands the hit back to the caller,
 * - the role chips rewrite the `from:` token instead of holding separate state,
 * - the pane is a plain region (no modal dialog) that closes on demand.
 *
 * i18n is real (test locale = en-US); assertions use resolved copy.
 */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MessageSearchPanel } from '../MessageSearchPanel'
import type { MessageSearchHit } from '@/services/search/message-search'

const { searchMessagesMock } = vi.hoisted(() => ({
  searchMessagesMock: vi.fn(),
}))

vi.mock('@/services/search/message-search', () => ({
  searchMessages: searchMessagesMock,
}))

const HITS: MessageSearchHit[] = [
  {
    messageId: 'm1',
    conversationId: 'c1',
    conversationTitle: 'React performance',
    projectName: 'Web',
    role: 'user',
    timestamp: new Date('2026-11-20T10:00:00').getTime(),
    snippet: { prefix: 'Please ', match: 'deploy', suffix: ' the service' },
  },
  {
    messageId: 'm2',
    conversationId: 'c2',
    conversationTitle: 'Release notes',
    projectName: null,
    role: 'assistant',
    timestamp: new Date('2026-11-19T09:00:00').getTime(),
    snippet: { prefix: 'We ', match: 'deploy', suffix: ' on Friday' },
  },
]

function renderPanel(overrides: Partial<Parameters<typeof MessageSearchPanel>[0]> = {}) {
  const onClose = vi.fn()
  const onSelectHit = vi.fn()
  render(<MessageSearchPanel open onClose={onClose} onSelectHit={onSelectHit} {...overrides} />)
  return { onClose, onSelectHit }
}

describe('MessageSearchPanel', () => {
  beforeEach(() => {
    searchMessagesMock.mockReset()
    searchMessagesMock.mockResolvedValue(HITS)
  })

  it('renders as a region, not a modal dialog', () => {
    renderPanel()
    expect(screen.getByRole('region', { name: 'Search messages' })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows the idle hint before anything is typed', () => {
    renderPanel()
    expect(
      screen.getByText(
        'Type a keyword to search messages across every conversation in this project'
      )
    ).toBeTruthy()
    expect(searchMessagesMock).not.toHaveBeenCalled()
  })

  it('scopes the query to the current project (never cross-project)', async () => {
    const user = userEvent.setup()
    renderPanel({ projectId: 'proj-1' })

    await user.type(screen.getByRole('textbox'), 'deploy')

    await waitFor(() => expect(searchMessagesMock).toHaveBeenCalled())
    expect(searchMessagesMock.mock.calls[0][0]).toMatchObject({ projectId: 'proj-1' })
  })

  it('scopes to standalone chats in the chats space', async () => {
    const user = userEvent.setup()
    renderPanel({ projectId: null, directOnly: true })

    await user.type(screen.getByRole('textbox'), 'deploy')

    await waitFor(() => expect(searchMessagesMock).toHaveBeenCalled())
    expect(searchMessagesMock.mock.calls[0][0]).toMatchObject({ directOnly: true })
  })

  it('runs the search and renders snippets with the match highlighted', async () => {
    const user = userEvent.setup()
    renderPanel()

    await user.type(screen.getByRole('textbox'), 'deploy')

    await waitFor(() => expect(searchMessagesMock).toHaveBeenCalled())
    expect(searchMessagesMock.mock.calls[0][0].parsed.text).toBe('deploy')

    await waitFor(() => expect(screen.getByText('React performance')).toBeTruthy())
    expect(screen.getByText('Web')).toBeTruthy()
    expect(screen.getAllByText('deploy')).toHaveLength(2)
    expect(screen.getByText('2 messages found')).toBeTruthy()
  })

  it('passes parsed filters to the service instead of raw text', async () => {
    const user = userEvent.setup()
    renderPanel()

    await user.type(screen.getByRole('textbox'), 'deploy from:me in:Web')

    await waitFor(() => expect(searchMessagesMock).toHaveBeenCalled())
    expect(searchMessagesMock.mock.calls[0][0].parsed).toMatchObject({
      text: 'deploy',
      role: 'user',
      scope: 'Web',
    })
  })

  it('hands the clicked hit back to the caller without closing the pane', async () => {
    const user = userEvent.setup()
    const { onSelectHit, onClose } = renderPanel()

    await user.type(screen.getByRole('textbox'), 'deploy')
    await waitFor(() => expect(screen.getByText('React performance')).toBeTruthy())

    await user.click(screen.getByText('React performance'))

    expect(onSelectHit).toHaveBeenCalledWith(HITS[0])
    // Picking a result only navigates — the pane must stay open for the next pick.
    expect(onClose).not.toHaveBeenCalled()
  })

  it('selects the next result with ArrowDown and jumps on Enter', async () => {
    const user = userEvent.setup()
    const { onSelectHit, onClose } = renderPanel()

    const input = screen.getByRole('textbox')
    await user.type(input, 'deploy')
    await waitFor(() => expect(screen.getByText('Release notes')).toBeTruthy())

    await user.keyboard('{ArrowDown}{Enter}')

    expect(onSelectHit).toHaveBeenCalledWith(HITS[1])
    expect(onClose).not.toHaveBeenCalled()
  })

  it('rewrites the query when a role chip is toggled', async () => {
    const user = userEvent.setup()
    renderPanel()

    const input = screen.getByRole('textbox') as HTMLInputElement
    await user.type(input, 'deploy')
    await user.click(screen.getByRole('button', { name: 'AI' }))

    expect(input.value).toBe('deploy from:ai')
    await waitFor(() =>
      expect(searchMessagesMock.mock.calls.at(-1)?.[0].parsed.role).toBe('assistant')
    )
  })

  it('shows the empty state when nothing matches', async () => {
    searchMessagesMock.mockResolvedValue([])
    const user = userEvent.setup()
    renderPanel()

    await user.type(screen.getByRole('textbox'), 'nothing-matches')

    await waitFor(() => expect(screen.getByText('No matching messages')).toBeTruthy())
  })

  it('closes from the header button', async () => {
    const user = userEvent.setup()
    const { onClose } = renderPanel()

    await user.click(screen.getByRole('button', { name: 'Close' }))

    expect(onClose).toHaveBeenCalled()
  })

  it('hides its own header when the mobile Drawer supplies one', () => {
    renderPanel({ showHeader: false })
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
  })
})
