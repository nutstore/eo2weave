/**
 * TopBar usage entry — the cost shortcut exists in the NARROW header only.
 *
 * Regression history, in two steps:
 *  1. the entry was first added only to the desktop branch, so the side panel —
 *     the very place the old corner chip had been covering the transcript —
 *     showed nothing;
 *  2. it was then added to every branch, which pushed the amount into the
 *     header on wide viewports too, where the message-area chip still fits and
 *     belongs. So: narrow branch only, wide viewports use
 *     ConversationUsageChip (asserted in ConversationUsageChip.test.tsx).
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
vi.mock('@/components/agent/useConversationUsage', () => {
  return {
    useConversationUsage: () => usageRef.current,
    formatUsageTokens: () => ({ input: '1.2k', output: '800', cache: '0' }),
  }
})
vi.mock('@/lib/fx-rate', () => ({
  useUsdToCnyRate: vi.fn(() => 7.2),
}))
vi.mock('@/components/settings/SettingsDialog', () => ({ SettingsDialog: () => null }))
vi.mock('../ProjectSwitcher', () => ({
  ProjectSwitcher: () => <div data-testid="project-switcher" />,
}))
vi.mock('../FolderSelector', () => ({
  FolderSelector: () => <div data-testid="folder-selector" />,
}))
vi.mock('@/components/chats/ChatActions', () => ({ ChatActions: () => <div /> }))
vi.mock('@/agent/workspace-assistant-context', () => ({ isSidePanelMode: () => true }))
vi.mock('@/store/flow.store', () => ({
  useFlowStore: (selector: (s: unknown) => unknown) => selector({ panelOpen: false }),
}))
vi.mock('@/store/conversation.store', () => {
  const state = { activeConversationId: 'conv-1', conversations: [] }
  const hook = (selector: (s: typeof state) => unknown) => selector(state)
  ;(hook as unknown as { getState: () => typeof state }).getState = () => state
  return { useConversationStore: hook }
})

/** Captured dialog props from the stub below (name must start with `mock` for vi.mock hoisting). */
const mockDialogCaptured: { current: { open: boolean; conversationId: string | null } | null } = {
  current: null,
}
vi.mock('@/components/agent/ConversationUsageDialog', () => ({
  ConversationUsageDialog: (props: { open: boolean; conversationId: string | null }) => {
    mockDialogCaptured.current = props
    return <div data-testid="usage-dialog" data-open={String(props.open)} />
  },
}))

import { act, fireEvent, render } from '@testing-library/react'
import { useConversationStore } from '@/store/conversation.store'
import { TopBar } from '../TopBar'

function renderTopBar(isMobile: boolean) {
  return render(
    <TopBar isMobile={isMobile} activeProjectName="Project" activeConversationName="Conversation" />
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

  it('keeps no new-conversation button in the narrow branch — it lives above the composer now', () => {
    // The side panel (and any narrow viewport) used to carry the primary
    // action in the header. It moved to ComposerContextBar so it sits next to
    // the input; the sidebar drawer still owns its own entry.
    const { container } = renderTopBar(true)
    expect(container.querySelector('[aria-label="sidebar.newWorkspace"]')).toBeNull()
  })

  it('renders NO entry in the wide branch — the message-area chip owns that width', () => {
    // Scope correction: PR #458 put the entry in every branch, which pulled a
    // message-area detail into the header even on wide viewports where the
    // corner chip still fits its gutter. The header entry is now narrow-only;
    // ConversationView mounts ConversationUsageChip when !isMobile.
    const { container } = renderTopBar(false)
    expect(usageEntry(container)).toBeNull()
  })

  it('renders the entry on the standalone chats route, narrow only', () => {
    // The chats branch renders BEFORE both usage branches in the JSX, which
    // used to leave standalone-chat users with no way to open the breakdown.
    // It keeps the entry for the same reason the project branches do — but
    // still only below 1024px, where the message area has no gutter.
    const narrow = render(
      <TopBar
        isMobile
        routeSpace="chats"
        onNewConversation={() => {}}
        activeProjectName="Project"
        activeConversationName="Conversation"
      />
    )
    expect(usageEntry(narrow.container)).toBeTruthy()

    const wide = render(
      <TopBar
        routeSpace="chats"
        onNewConversation={() => {}}
        activeProjectName="Project"
        activeConversationName="Conversation"
      />
    )
    expect(usageEntry(wide.container)).toBeNull()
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

  it('closes the open dialog when the active conversation switches — synchronously, not one frame late', async () => {
    // The entry reads the ACTIVE conversation's usage. With the dialog open,
    // switching to another conversation must close it rather than silently
    // repoint it at the new conversation's numbers. Sourcery round 4: the
    // old close ran in an effect, one painted frame AFTER the dialog had
    // already rendered the new conversation's numbers. The gate is now
    // `open && activeConversationId === openedForId`, evaluated during
    // render — the same render pass that sees the new id already refuses.
    // The dialog is stubbed so its props are observable without Radix
    // portal indirection.
    const { TopBar: TopBarWithStub } = await import('../TopBar')
    const view = render(
      <TopBarWithStub isMobile activeProjectName="Project" activeConversationName="Conversation" />
    )
    fireEvent.click(usageEntry(view.container)!)
    expect(
      view.container.querySelector('[data-testid="usage-dialog"]')?.getAttribute('data-open')
    ).toBe('true')
    expect(mockDialogCaptured.current?.open).toBe(true)

    act(() => {
      ;(
        useConversationStore as unknown as { getState: () => { activeConversationId: string } }
      ).getState().activeConversationId = 'conv-2'
    })
    // The mock store has no pub/sub, so push the new id through a re-render
    // (the real store would do this itself on setActiveConversation).
    view.rerender(
      <TopBarWithStub isMobile activeProjectName="Project" activeConversationName="Conversation" />
    )
    // Same render pass that sees the new conversation id → already closed.
    expect(
      view.container.querySelector('[data-testid="usage-dialog"]')?.getAttribute('data-open')
    ).toBe('false')
    expect(mockDialogCaptured.current?.open).toBe(false)
  })
})
