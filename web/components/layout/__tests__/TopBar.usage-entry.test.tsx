/**
 * TopBar usage entry — the cost shortcut must exist in BOTH header layouts.
 *
 * Regression: the entry was first added only to the desktop branch of TopBar.
 * The side panel renders the `isMobile` branch (useMobile = viewport < 1024px),
 * so in the very place the cost chip had been covering the transcript, the new
 * entry was invisible. These tests assert the entry on both branches.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const usageRef: {
  current: { amountLabel: string | null; formatted: { total: string | null } } | null
} = { current: null }

vi.mock('@/i18n', () => ({
  useT: () => (key: string) => key,
  useLocale: () => ['zh-CN', () => {}],
  LOCALE_LABELS: {},
}))
vi.mock('@/components/agent/useConversationUsage', () => ({
  useConversationUsage: () => usageRef.current,
  formatUsageTokens: () => ({ input: '1.2k', output: '800', cache: '0' }),
}))
vi.mock('@/components/settings/SettingsDialog', () => ({ SettingsDialog: () => null }))
vi.mock('../ProjectSwitcher', () => ({ ProjectSwitcher: () => <div data-testid="project-switcher" /> }))
vi.mock('../FolderSelector', () => ({ FolderSelector: () => <div data-testid="folder-selector" /> }))
vi.mock('@/components/chats/ChatActions', () => ({ ChatActions: () => <div /> }))
vi.mock('@/agent/workspace-assistant-context', () => ({ isSidePanelMode: () => true }))
vi.mock('@/store/flow.store', () => ({ useFlowStore: (selector: (s: unknown) => unknown) => selector({ panelOpen: false }) }))
vi.mock('@/store/conversation.store', () => {
  const state = { activeConversationId: 'conv-1', conversations: [] }
  const hook = (selector: (s: typeof state) => unknown) => selector(state)
  ;(hook as unknown as { getState: () => typeof state }).getState = () => state
  return { useConversationStore: hook }
})

import { act, fireEvent, render } from '@testing-library/react'
import { useConversationStore } from '@/store/conversation.store'
import { TopBar } from '../TopBar'

function renderTopBar(isMobile: boolean) {
  return render(
    <TopBar isMobile={isMobile} activeProjectName="Project" activeConversationName="Conversation" />,
  )
}

/** The usage entry is the only header control that opens a dialog. */
function usageEntry(container: HTMLElement) {
  return container.querySelector('[aria-haspopup="dialog"]')
}

describe('TopBar conversation-usage entry', () => {
  beforeEach(() => {
    usageRef.current = { amountLabel: '~¥0.161', formatted: { total: '¥0.161' } }
  })

  it('renders the entry in the narrow branch — the one the side panel uses', () => {
    const { container } = renderTopBar(true)
    const entry = usageEntry(container)
    expect(entry).toBeTruthy()
    // Bare amount, no icon — but WITH the "~" marker: the figure is an
    // estimate from published pricing, not a billed amount.
    expect(entry?.textContent).toBe('~¥0.161')
    expect(entry?.querySelector('svg')).toBeNull()
  })

  it('sits to the left of the new-conversation button in the narrow branch', () => {
    const { container } = renderTopBar(true)
    const entry = usageEntry(container)!
    const newConversation = container.querySelector('[aria-label="sidebar.newWorkspace"]')!
    expect(newConversation).toBeTruthy()
    // Node.DOCUMENT_POSITION_FOLLOWING (4): the primary action comes after it.
    expect(entry.compareDocumentPosition(newConversation) & 4).toBe(4)
  })

  it('renders the entry in the wide branch too', () => {
    const { container } = renderTopBar(false)
    expect(usageEntry(container)).toBeTruthy()
  })

  it('renders the entry on the standalone chats route — previously absent there', () => {
    // The chats branch renders BEFORE both usage branches in the JSX, which
    // used to leave standalone-chat users with no way to open the breakdown.
    const { container } = render(
      <TopBar
        routeSpace="chats"
        onNewConversation={() => {}}
        activeProjectName="Project"
        activeConversationName="Conversation"
      />,
    )
    expect(usageEntry(container)).toBeTruthy()
  })

  it('stays hidden while the conversation has no usage', () => {
    usageRef.current = null
    expect(usageEntry(renderTopBar(true).container)).toBeNull()
    expect(usageEntry(renderTopBar(false).container)).toBeNull()
  })

  it('keeps the entry visible at narrow mobile widths — no width-based hiding', () => {
    // Regression: `max-[360px]:hidden` used to hide the ONLY dialog trigger
    // on ≤360px viewports with no replacement in the mobile More panel, so
    // small-phone users could not open the breakdown at all.
    const { container } = renderTopBar(true)
    const entry = usageEntry(container)!
    expect(entry.className).not.toContain('max-[360px]:hidden')
    expect(entry.className).not.toContain('hidden')
  })

  it('closes the open dialog when the active conversation switches', async () => {
    // The entry reads the ACTIVE conversation's usage. With the dialog open,
    // switching to another conversation must close it rather than silently
    // repoint it at the new conversation's numbers. The dialog is stubbed so
    // its open state is observable without Radix portal indirection.
    vi.mock('@/components/agent/ConversationUsageDialog', () => ({
      ConversationUsageDialog: (props: { open: boolean }) => (
        <div data-testid="usage-dialog" data-open={String(props.open)} />
      ),
    }))
    // Re-import AFTER the mock so the child picks up this file's dialog stub.
    const { TopBar: TopBarWithStub } = await import('../TopBar')
    const view = render(
      <TopBarWithStub isMobile activeProjectName="Project" activeConversationName="Conversation" />,
    )
    fireEvent.click(usageEntry(view.container)!)
    expect(view.container.querySelector('[data-testid="usage-dialog"]')?.getAttribute('data-open')).toBe('true')

    act(() => {
      (useConversationStore as unknown as { getState: () => { activeConversationId: string } }).getState().activeConversationId = 'conv-2'
    })
    // The mock store has no pub/sub, so push the new id through a re-render
    // (the real store would do this itself on setActiveConversation).
    view.rerender(
      <TopBarWithStub isMobile activeProjectName="Project" activeConversationName="Conversation" />,
    )
    expect(view.container.querySelector('[data-testid="usage-dialog"]')?.getAttribute('data-open')).toBe('false')
  })
})
