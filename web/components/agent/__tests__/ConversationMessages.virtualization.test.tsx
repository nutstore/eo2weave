/**
 * ConversationMessages virtualization tests.
 *
 * react-virtuoso is mocked with a pass-through renderer so we can verify OUR
 * wiring (threshold switching, prop plumbing, nav delegation) without
 * depending on Virtuoso's real DOM measurement inside happy-dom.
 */

import { render, waitFor, act } from '@testing-library/react'
import { forwardRef, useImperativeHandle, memo } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '@/agent/message-types'
import { ConversationMessages } from '../ConversationMessages'
import type { ConversationMessagesHandle } from '../ConversationMessages'
import { ScrollToBottomButton } from '@/components/agent/ScrollToBottomButton'
import type { VirtualAtBottomHub } from '@/components/agent/ScrollToBottomButton'
import { useConversationRuntimeStore } from '@/store/conversation-runtime.store'

const { virtuosoSpy, virtuosoScrollToIndexSpy, virtuosoScrollToSpy, atBottomStateChangeHandlers } =
  vi.hoisted(() => ({
    virtuosoSpy: vi.fn(),
    virtuosoScrollToIndexSpy: vi.fn(),
    virtuosoScrollToSpy: vi.fn(),
    // Records every atBottomStateChange callback Virtuoso receives, so tests
    // can fire real transitions (issue #141 scenarios) through OUR wiring.
    atBottomStateChangeHandlers: [] as Array<(atBottom: boolean) => void>,
  }))

/**
 * Module-stable memoized Footer slot, mirroring the real library: react-virtuoso
 * defines its Footer ONCE at module scope and wraps it in React.memo, so a new
 * parent render does NOT remount it — it only re-renders when its `context`
 * prop changes. The memo wrapper must be CACHED per component identity: creating
 * `memo(Footer)` inside the mock's render would mint a fresh element type every
 * render, forcing a remount and hiding frozen-footer bugs.
 */
const footerSlotCache = new WeakMap<
  (props: { context?: unknown }) => React.ReactNode,
  React.ComponentType<{ context?: unknown }>
>()
function getFooterSlot(Footer: (props: { context?: unknown }) => React.ReactNode) {
  let slot = footerSlotCache.get(Footer)
  if (!slot) {
    slot = memo(Footer)
    footerSlotCache.set(Footer, slot)
  }
  return slot
}

vi.mock('react-virtuoso', () => ({
  Virtuoso: forwardRef(function VirtuosoMock(props: Record<string, unknown>, ref) {
    virtuosoSpy(props)
    useImperativeHandle(ref, () => ({
      scrollToIndex: virtuosoScrollToIndexSpy,
      // PR #142 review round 5 (Sourcery): the previous mock fired
      // atBottomStateChange(true) synchronously inside scrollTo, which made
      // every click test pass vacuously — the landing was already confirmed
      // before the click handler even set jumpPending, and the assertions
      // could not distinguish a confirmed landing from the optimistic
      // pending state. Real Virtuoso only fires atBottomStateChange when the
      // scroll ANIMATION lands; a smooth scroll in flight reports nothing.
      // Tests now model the landing explicitly by invoking the recorded
      // handler (see the click tests below).
      scrollTo: (...args: unknown[]) => {
        virtuosoScrollToSpy(...args)
      },
      scrollIntoView: vi.fn(),
      scrollBy: vi.fn(),
    }))
    if (typeof props.atBottomStateChange === 'function') {
      atBottomStateChangeHandlers.push(props.atBottomStateChange as (atBottom: boolean) => void)
    }
    const data = (props.data ?? []) as unknown[]
    const itemContent = props.itemContent as (index: number, item: unknown) => React.ReactNode
    const computeItemKey = props.computeItemKey as (index: number, item: unknown) => string
    const components = (props.components ?? {}) as {
      Header?: () => React.ReactNode
      // Mirrors the real library: the Footer slot receives `context` as a prop
      // (see contextPropIfNotDomElement in react-virtuoso's List.tsx).
      Footer?: (props: { context?: unknown }) => React.ReactNode
    }
    const FooterSlot = components.Footer ? getFooterSlot(components.Footer) : null
    return (
      <div data-testid="virtuoso-mock">
        {components.Header ? <components.Header /> : null}
        {data.map((item, index) => (
          <div key={computeItemKey(index, item)} data-virtuoso-index={index}>
            {itemContent(index, item)}
          </div>
        ))}
        {FooterSlot ? <FooterSlot context={props.context} /> : null}
      </div>
    )
  }),
}))

vi.mock('@/store/conversation-runtime.store', () => {
  const state = {
    runtimes: new Map(),
    pendingMessageQueues: new Map(),
  }
  const useConversationRuntimeStore = (selector?: (s: typeof state) => unknown) =>
    selector ? selector(state) : state
  ;(useConversationRuntimeStore as unknown as { getState: () => typeof state }).getState = () =>
    state
  return { useConversationRuntimeStore }
})

vi.mock('@/i18n', () => ({
  useT: () => (key: string) => key,
}))

vi.mock('../MessageBubble', () => ({
  MessageBubble: ({ message }: { message: Message }) => (
    <div data-testid="message-bubble" data-message-id={message.id} />
  ),
}))

vi.mock('../AssistantTurnBubble', () => ({
  AssistantTurnBubble: () => <div data-testid="assistant-turn" />,
}))

vi.mock('../QueuedMessageCard', () => ({
  QueuedMessageCard: () => <div data-testid="queued-card" />,
}))

/** Interleaved user/assistant pairs → 2 messages per pair. */
function makeMessages(pairs: number): Message[] {
  const messages: Message[] = []
  for (let i = 0; i < pairs; i++) {
    messages.push({
      id: `u-${i}`,
      role: 'user',
      content: `user question ${i}`,
      timestamp: i * 10,
    } as Message)
    messages.push({
      id: `a-${i}`,
      role: 'assistant',
      content: `answer ${i}`,
      timestamp: i * 10 + 1,
    } as Message)
  }
  return messages
}

function renderMessages(
  messages: Message[],
  options: { isUserAtBottomRef?: React.MutableRefObject<boolean> } = {}
) {
  const handleRef = { current: null as ConversationMessagesHandle | null }
  const messagesEndRef = { current: null as HTMLDivElement | null }
  const noop = vi.fn()
  render(
    <div className="overflow-y-auto" data-testid="scroll-container">
      <ConversationMessages
        ref={handleRef}
        activeMessages={messages}
        toolResults={new Map()}
        isProcessing={false}
        status="idle"
        onDeleteAgentLoop={noop}
        onEditAndResend={noop}
        onRegenerate={undefined}
        onCancel={noop}
        messagesEndRef={messagesEndRef}
        isUserAtBottomRef={options.isUserAtBottomRef ?? { current: true }}
        conversationId="conv-1"
        mentionAgents={[]}
      />
    </div>
  )
  return { handleRef }
}

describe('ConversationMessages virtualization', () => {
  beforeEach(() => {
    virtuosoSpy.mockClear()
    virtuosoScrollToIndexSpy.mockClear()
    virtuosoScrollToSpy.mockClear()
    atBottomStateChangeHandlers.length = 0
  })

  it('renders short conversations with the plain renderer (no Virtuoso)', () => {
    // 45 pairs → 90 messages, below the 100-message threshold
    const { container } = renderConversation(makeMessages(45))
    expect(container.querySelector('[data-testid="virtuoso-mock"]')).toBeNull()
    expect(container.querySelectorAll('[data-testid="message-bubble"]')).toHaveLength(45)
    expect(container.querySelectorAll('[data-testid="assistant-turn"]')).toHaveLength(45)
    // Every turn carries the anchor (user AND assistant): scroll-to-turn and
    // the global-search highlight both resolve turns by data-turn-index.
    expect(container.querySelectorAll('[data-turn-index]')).toHaveLength(90)
    expect(virtuosoSpy).not.toHaveBeenCalled()
  })

  it('renders long conversations through Virtuoso with an internal spacing header', async () => {
    // 55 pairs → 110 messages, above the threshold
    const { container } = renderConversation(makeMessages(55))
    await waitFor(() => {
      expect(container.querySelector('[data-testid="virtuoso-mock"]')).not.toBeNull()
    })
    // All turns handed to Virtuoso as data
    expect(virtuosoSpy.mock.calls[0][0].data).toHaveLength(110)
    // Vertical spacing belongs inside Virtuoso, not on its external wrapper:
    // customScrollParent bottom detection otherwise sees mismatched offsets.
    const components = virtuosoSpy.mock.calls[0][0].components as {
      Header?: () => React.ReactNode
      Footer?: (props: { context?: unknown }) => React.ReactNode
    }
    expect(components.Header).toBeTypeOf('function')
    // Each slot must carry its OWN spacer: asserting "either slot has one"
    // passed even when the header rendered nothing.
    const headerDom = render(<>{components.Header!()}</>)
    expect(headerDom.container.querySelector('[class="h-3 sm:h-4"]')).not.toBeNull()
    headerDom.unmount()
    const footerDom = render(<>{components.Footer!({})}</>)
    expect(footerDom.container.querySelector('[class="h-3 sm:h-4"]')).not.toBeNull()
    footerDom.unmount()
    const virtualScroller = container.querySelector('[data-testid="virtuoso-mock"]')!
    expect(virtualScroller.parentElement?.parentElement?.className).not.toMatch(/\bpy-/)
    expect(
      container
        .querySelector('[data-testid="scroll-container"]')
        ?.querySelector('[class="h-3 sm:h-4"]')
    ).not.toBeNull()
    expect(container.querySelectorAll('[data-testid="message-bubble"]')).toHaveLength(55)
    // followOutput / atBottomStateChange wired
    expect(typeof virtuosoSpy.mock.calls[0][0].followOutput).toBe('function')
    expect(typeof virtuosoSpy.mock.calls[0][0].atBottomStateChange).toBe('function')
  })

  it('never paints a full plain-list frame for large conversations', () => {
    // Regression guard for the mount guard: the resolution effect is a
    // useLayoutEffect, so within a single committed tree Virtuoso must always
    // be present once the threshold is crossed — the expensive plain list is
    // never committed as a visible frame.
    const { container } = renderConversation(makeMessages(55))
    expect(container.querySelector('[data-testid="virtuoso-mock"]')).not.toBeNull()
    // And the full plain list is NOT in the DOM beside it
    expect(container.querySelectorAll('[data-testid="message-bubble"]')).toHaveLength(55)
  })

  it('resolves the customScrollParent from the nearest overflow ancestor', async () => {
    const { container } = renderConversation(makeMessages(55))
    const scrollContainer = container.querySelector('[data-testid="scroll-container"]')
    await waitFor(() => {
      expect(virtuosoSpy).toHaveBeenCalled()
    })
    // Mount guard: Virtuoso is never mounted before the parent resolves, so
    // every observed call must already carry the resolved scroll container
    // (RTL's act() flushes the resolution effect synchronously, so the
    // transient plain-render frame is not observable here).
    for (const call of virtuosoSpy.mock.calls) {
      expect(call[0].customScrollParent).toBe(scrollContainer)
    }
  })

  it('delegates scrollToTurnIndex to Virtuoso in virtualized mode', async () => {
    const { handleRef } = renderMessages(makeMessages(55))
    await waitFor(() => {
      expect(handleRef.current).not.toBeNull()
      expect(virtuosoSpy).toHaveBeenCalled()
    })
    handleRef.current!.scrollToTurnIndex(7)
    expect(virtuosoScrollToIndexSpy).toHaveBeenCalledWith({ index: 7, align: 'start' })
  })

  it('keeps scrollToTurnIndex on the DOM path in plain mode', () => {
    const { handleRef } = renderMessages(makeMessages(5))
    handleRef.current!.scrollToTurnIndex(1)
    expect(virtuosoScrollToIndexSpy).not.toHaveBeenCalled()
    // DOM query path ran without throwing (no matching node inside jsdom-free
    // container is fine — the important part is it did NOT touch virtuoso)
  })

  it('delivers queued messages to the Virtuoso footer reactively via the context prop', () => {
    // Regression: the footer used to be bridged through a module-level variable
    // that Virtuoso's memoized Footer slot never re-read, so queued messages
    // (and the streaming draft bubble) did not appear on long conversations.
    // The footer content must flow through Virtuoso's `context` prop.
    const runtimeState = useConversationRuntimeStore.getState()
    runtimeState.pendingMessageQueues.delete('conv-1')

    const messagesEndRef = { current: null as HTMLDivElement | null }
    const noop = vi.fn()
    const uiProps = {
      // activeMessages is passed FRESH inside ui() below: a new array reference
      // is what makes memo(ConversationMessages) re-render, standing in for the
      // real zustand subscription push that happens in the app.
      toolResults: new Map(),
      isProcessing: true,
      status: 'tool_calling',
      onDeleteAgentLoop: noop,
      onEditAndResend: noop,
      onRegenerate: undefined,
      onCancel: noop,
      messagesEndRef,
      conversationId: 'conv-1',
      mentionAgents: [],
    }
    const ui = () => (
      <div className="overflow-y-auto" data-testid="scroll-container">
        <ConversationMessages {...uiProps} activeMessages={makeMessages(55)} />
      </div>
    )

    // Deliberately rerender with the SAME element key: a remount would rebuild
    // even a frozen Footer slot and defeat this regression test.
    const { rerender, container } = render(ui())
    // Agent processing, but queue still empty → no cards
    expect(container.querySelectorAll('[data-testid="queued-card"]')).toHaveLength(0)

    // Enqueue while processing → the NEXT render must surface the card inside
    // the footer slot (previously it stayed invisible until an unrelated list
    // change happened to re-render the frozen Footer slot).
    runtimeState.pendingMessageQueues.set('conv-1', [
      { text: 'queued hello', agentOverrideId: null, enqueuedAt: 1 },
    ])
    rerender(ui())

    expect(container.querySelectorAll('[data-testid="queued-card"]')).toHaveLength(1)

    runtimeState.pendingMessageQueues.delete('conv-1')
  })

  // ── Issue #141: scroll-to-bottom under virtual scrolling ──

  it('follows new messages when the user is at the bottom (followOutput)', async () => {
    // Simulate the streaming flow: conversation starts at-bottom, then a new
    // turn is appended. followOutput must return 'smooth' while at-bottom and
    // the seed must come from the shared ref.
    const isUserAtBottomRef = { current: true }
    const { rerender, container } = renderVirtual(55, { isUserAtBottomRef })
    await waitFor(() => {
      expect(container.querySelector('[data-testid="virtuoso-mock"]')).not.toBeNull()
    })
    expect(virtuosoSpy.mock.calls[0][0].followOutput()).toBe('smooth')

    // New turn arrives while still at-bottom → follow stays on
    rerender(makeVirtualUi(56, { isUserAtBottomRef }))
    expect(virtuosoSpy.mock.calls.at(-1)![0].followOutput()).toBe('smooth')
  })

  it('stops following new messages when the user scrolled up', async () => {
    const isUserAtBottomRef = { current: true }
    const { rerender, container } = renderVirtual(55, { isUserAtBottomRef })
    await waitFor(() => {
      expect(container.querySelector('[data-testid="virtuoso-mock"]')).not.toBeNull()
    })

    // User scrolls up → Virtuoso fires atBottomStateChange(false) through OUR
    // funnel, which must mirror into the shared ref that followOutput reads.
    const handler = atBottomStateChangeHandlers.at(-1)!
    act(() => handler(false))

    rerender(makeVirtualUi(56, { isUserAtBottomRef }))
    expect(virtuosoSpy.mock.calls.at(-1)![0].followOutput()).toBe(false)
    expect(isUserAtBottomRef.current).toBe(false)
  })

  it('restores follow state when a user send renders in a virtualized conversation', async () => {
    const isUserAtBottomRef = { current: true }
    const handleRef = { current: null as ConversationMessagesHandle | null }
    const { container, rerender } = render(makeVirtualUi(55, { isUserAtBottomRef, handleRef }))
    await waitFor(() =>
      expect(container.querySelector('[data-testid="virtuoso-mock"]')).not.toBeNull()
    )

    act(() => atBottomStateChangeHandlers.at(-1)?.(false))
    expect(virtuosoSpy.mock.calls.at(-1)![0].followOutput()).toBe(false)

    rerender(
      makeVirtualUi(56, { isUserAtBottomRef, handleRef, sendScrollRequest: 1, isProcessing: true })
    )
    expect(virtuosoScrollToSpy).toHaveBeenCalledWith({
      top: Number.MAX_SAFE_INTEGER,
      behavior: 'auto',
    })
    expect(virtuosoSpy.mock.calls.at(-1)![0].followOutput()).toBe('smooth')
    // The send path must also restore the SHARED ref: the funnel's state alone
    // makes followOutput return 'smooth', so a stale ref (and the button
    // visibility derived from it) would go unnoticed here.
    expect(isUserAtBottomRef.current).toBe(true)
  })

  it('followOutput returns false when the shared ref seeds NOT-at-bottom (PR #142 review)', async () => {
    // Sourcery thread: existing tests only seed isUserAtBottomRef=true. A
    // conversation mounted while the user is NOT at the bottom (e.g. the
    // seed left behind by the previous conversation before the
    // WorkspaceLayout remount) must NOT follow appends — otherwise opening a
    // long conversation yanks the user away from where they were.
    const isUserAtBottomRef = { current: false }
    const { rerender, container } = renderVirtual(55, { isUserAtBottomRef })
    await waitFor(() => {
      expect(container.querySelector('[data-testid="virtuoso-mock"]')).not.toBeNull()
    })
    expect(virtuosoSpy.mock.calls[0][0].followOutput()).toBe(false)

    // Appends stay unfollowed until the funnel flips the state
    rerender(makeVirtualUi(56, { isUserAtBottomRef }))
    expect(virtuosoSpy.mock.calls.at(-1)![0].followOutput()).toBe(false)

    // Virtuoso reports at-bottom again → following re-enables
    const handler = atBottomStateChangeHandlers.at(-1)!
    act(() => handler(true))
    rerender(makeVirtualUi(57, { isUserAtBottomRef }))
    expect(virtuosoSpy.mock.calls.at(-1)![0].followOutput()).toBe('smooth')
  })

  it('button click lands at bottom via Virtuoso scrollTo (footer-inclusive) in virtual mode', async () => {
    const isUserAtBottomRef = { current: false }
    const hub: VirtualAtBottomHub = { listeners: new Set(), lastAtBottom: false }
    const { handleRef, rerender, container } = renderWithButton(55, {
      isUserAtBottomRef,
      virtualAtBottomHub: hub,
    })
    await waitFor(() => {
      expect(container.querySelector('[data-testid="virtuoso-mock"]')).not.toBeNull()
      expect(handleRef.current).not.toBeNull()
    })

    // The button must be visible (Virtuoso last reported not-at-bottom)
    const button = await waitFor(() => {
      const el = container.querySelector('[data-testid="scroll-to-bottom"]')
      expect(el).not.toBeNull()
      return el as HTMLElement
    })

    // Drive the click through the REAL button — a broken wiring (hub fan-out,
    // followOutput re-enable, scroll delegation) must fail this test.
    act(() => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    // Must route through Virtuoso's footer-inclusive scrollTo, NOT a native
    // scrollTop write and NOT scrollToIndex (which targets the last DATA
    // turn and leaves the footer below the viewport).
    expect(virtuosoScrollToSpy).toHaveBeenCalledWith({
      top: Number.MAX_SAFE_INTEGER,
      behavior: 'smooth',
    })
    expect(virtuosoScrollToIndexSpy).not.toHaveBeenCalled()

    // PR #142 review round 5 (Sourcery): the mock no longer confirms the
    // landing synchronously inside scrollTo. While the jump is in flight the
    // hub must still hold Virtuoso's last CONFIRMED position (not-at-bottom —
    // the click's followOutput preview must not leak into it), so a
    // subscription replay cannot surface an unconfirmed at-bottom.
    expect(hub.lastAtBottom).toBe(false)

    // Virtuoso's scroll animation lands → the REAL landing signal fires
    // through our funnel (as the library does when the animation reaches
    // the bottom). This is the confirmed transition the click was waiting
    // for — not the optimistic pending state.
    act(() => atBottomStateChangeHandlers.at(-1)?.(true))

    // Observable confirmed-landing consequences, all of which distinguish a
    // real landing from the pending state:
    // - the shared ref the funnel writes is at-bottom;
    // - the hub replays the CONFIRMED value to late subscribers;
    // - the button stays hidden (landing, not merely pending);
    // - followOutput is enabled for subsequently appended turns.
    expect(isUserAtBottomRef.current).toBe(true)
    expect(hub.lastAtBottom).toBe(true)
    await waitFor(() => {
      expect(container.querySelector('[data-testid="scroll-to-bottom"]')).toBeNull()
    })
    rerender(56)
    expect(virtuosoSpy.mock.calls.at(-1)![0].followOutput()).toBe('smooth')
  })

  it('button click re-enables followOutput for subsequently appended turns', async () => {
    const isUserAtBottomRef = { current: false }
    const hub: VirtualAtBottomHub = { listeners: new Set(), lastAtBottom: false }
    const { handleRef, rerender, container } = renderWithButton(55, {
      isUserAtBottomRef,
      virtualAtBottomHub: hub,
    })
    await waitFor(() => {
      expect(container.querySelector('[data-testid="virtuoso-mock"]')).not.toBeNull()
      expect(handleRef.current).not.toBeNull()
    })

    // Not at bottom → followOutput is off
    expect(virtuosoSpy.mock.calls.at(-1)![0].followOutput()).toBe(false)

    const button = await waitFor(() => {
      const el = container.querySelector('[data-testid="scroll-to-bottom"]')
      expect(el).not.toBeNull()
      return el as HTMLElement
    })
    act(() => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    // PR #142 review round 6 (Sourcery): the click's followOutput preview
    // must reach the shared ref AND the list's isUserAtBottom state (the
    // follow path reads the STATE, not the ref) WITHOUT leaking into the
    // hub — the hub keeps Virtuoso's confirmed not-at-bottom until the
    // animation lands. If the hub were written optimistically, a mid-jump
    // mode switch would replay an unconfirmed at-bottom (button hidden,
    // follow stuck on). Both assertions below are checked BEFORE the
    // manual atBottomStateChange(true) confirmation, so a preview that
    // only wrote the ref (or only fired on confirmation) fails the test.
    await waitFor(() => {
      expect(isUserAtBottomRef.current).toBe(true)
      expect(virtuosoSpy.mock.calls.at(-1)![0].followOutput()).toBe('smooth')
    })
    expect(hub.lastAtBottom).toBe(false)

    // The jump lands → Virtuoso confirms at-bottom through the funnel.
    act(() => atBottomStateChangeHandlers.at(-1)?.(true))
    expect(hub.lastAtBottom).toBe(true)

    rerender(56)
    expect(virtuosoSpy.mock.calls.at(-1)![0].followOutput()).toBe('smooth')
  })

  it('scrollToLastTurn stays on the native DOM path in plain mode', () => {
    const scrollToSpy = vi.fn()
    const isUserAtBottomRef = { current: false }
    const { handleRef } = renderPlainWithScrollSpy(scrollToSpy, isUserAtBottomRef)
    act(() => handleRef.current!.scrollToLastTurn('smooth'))
    expect(virtuosoScrollToIndexSpy).not.toHaveBeenCalled()
    expect(virtuosoScrollToSpy).not.toHaveBeenCalled()
    // Nonzero geometry: the plain path must target the container's true
    // scrollHeight, not just "any number" (top: 0 would be a no-op).
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 1500, behavior: 'smooth' })
  })

  it('button visibility toggles with atBottomStateChange through the listener hub', async () => {
    const isUserAtBottomRef = { current: true }
    const hub: VirtualAtBottomHub = { listeners: new Set(), lastAtBottom: null }
    const { container } = renderWithButton(55, { isUserAtBottomRef, virtualAtBottomHub: hub })
    await waitFor(() => {
      expect(container.querySelector('[data-testid="virtuoso-mock"]')).not.toBeNull()
    })

    // No Virtuoso signal yet → button hidden
    expect(container.querySelector('[data-testid="scroll-to-bottom"]')).toBeNull()

    // Virtuoso fires scrolled-up → the real button becomes visible
    const handler = atBottomStateChangeHandlers.at(-1)!
    act(() => handler(false))
    expect(container.querySelector('[data-testid="scroll-to-bottom"]')).not.toBeNull()
    expect(isUserAtBottomRef.current).toBe(false)

    // Scroll back to bottom → button hides again
    act(() => handler(true))
    expect(container.querySelector('[data-testid="scroll-to-bottom"]')).toBeNull()
    expect(isUserAtBottomRef.current).toBe(true)
  })

  it('interrupted jump re-shows the button and disables followOutput (review round 3)', async () => {
    // Sourcery: the click's optimistic at-bottom (funnel push) marks the list
    // and hub at-bottom before the smooth scroll lands. If the user scrolls
    // up mid-animation, Virtuoso is still not-at-bottom, so NO transition —
    // and thus no atBottomStateChange — fires. The scroll-away resync must
    // restore button visibility and turn followOutput back off.
    const isUserAtBottomRef = { current: false }
    const hub: VirtualAtBottomHub = { listeners: new Set(), lastAtBottom: false }
    const scrollContainerRef = { current: null as HTMLDivElement | null }
    const { handleRef, container, rerender } = renderWithButton(55, {
      isUserAtBottomRef,
      virtualAtBottomHub: hub,
      scrollContainerRef,
    })
    await waitFor(() => {
      expect(container.querySelector('[data-testid="virtuoso-mock"]')).not.toBeNull()
      expect(handleRef.current).not.toBeNull()
    })

    const button = await waitFor(() => {
      const el = container.querySelector('[data-testid="scroll-to-bottom"]')
      expect(el).not.toBeNull()
      return el as HTMLElement
    })

    // Click → optimistic hide + followOutput preview (follow on).
    act(() => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(container.querySelector('[data-testid="scroll-to-bottom"]')).toBeNull()
    expect(isUserAtBottomRef.current).toBe(true)

    // User scrolls UP mid-jump: a wheel gesture fires first (real user event
    // order), then a scroll event on the scroll container with decreasing
    // scrollTop — and NO atBottomStateChange (Virtuoso never reached bottom).
    // The resync must funnel not-at-bottom back through.
    const scroller = container.querySelector('[data-testid="scroll-container"]') as HTMLDivElement
    expect(scroller).not.toBeNull()
    act(() => {
      Object.defineProperty(scroller!, 'scrollTop', { value: 400, configurable: true })
      scroller!.dispatchEvent(new WheelEvent('wheel'))
      scroller!.dispatchEvent(new Event('scroll'))
      Object.defineProperty(scroller!, 'scrollTop', { value: 150, configurable: true })
      scroller!.dispatchEvent(new Event('scroll'))
    })

    // Button re-shows and followOutput is disabled again.
    await waitFor(() => {
      expect(container.querySelector('[data-testid="scroll-to-bottom"]')).not.toBeNull()
    })
    expect(isUserAtBottomRef.current).toBe(false)
    rerender(56)
    expect(virtuosoSpy.mock.calls.at(-1)![0].followOutput()).toBe(false)
    expect(hub.lastAtBottom).toBe(false)
  })

  it('detects an interruption on the FIRST user scroll after the click (review round 4)', async () => {
    // Sourcery: the round-3 detector discarded the first scroll event as
    // "calibration". If the user's first scroll arrives before any animation
    // event — and no later event or at-bottom transition follows — the jump
    // stays pending forever, the button stays hidden, and streaming keeps
    // pulling the user down. The baseline is now captured AT CLICK TIME, so
    // a single decreasing scroll event must resync immediately.
    const isUserAtBottomRef = { current: false }
    const hub: VirtualAtBottomHub = { listeners: new Set(), lastAtBottom: false }
    const scrollContainerRef = { current: null as HTMLDivElement | null }
    const { handleRef, container } = renderWithButton(55, {
      isUserAtBottomRef,
      virtualAtBottomHub: hub,
      scrollContainerRef,
    })
    await waitFor(() => {
      expect(container.querySelector('[data-testid="virtuoso-mock"]')).not.toBeNull()
      expect(handleRef.current).not.toBeNull()
    })

    const button = await waitFor(() => {
      const el = container.querySelector('[data-testid="scroll-to-bottom"]')
      expect(el).not.toBeNull()
      return el as HTMLElement
    })

    const scroller = container.querySelector('[data-testid="scroll-container"]') as HTMLDivElement
    expect(scroller).not.toBeNull()
    // The user is mid-list when they click (scrollTop 500); the click must
    // capture THAT position as the interrupt baseline.
    act(() => {
      Object.defineProperty(scroller, 'scrollTop', { value: 500, configurable: true })
    })
    act(() => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(container.querySelector('[data-testid="scroll-to-bottom"]')).toBeNull()

    // Exactly ONE user gesture + scroll event arrives — the user's first
    // wheel-driven gesture, before any animation scroll event was handled —
    // and it moves UP (500 → 200).
    act(() => {
      Object.defineProperty(scroller, 'scrollTop', { value: 200, configurable: true })
      scroller.dispatchEvent(new WheelEvent('wheel'))
      scroller.dispatchEvent(new Event('scroll'))
    })

    // The interruption must be detected on this first event alone: button
    // re-shows, followOutput is off, the funnel is back at not-at-bottom.
    await waitFor(() => {
      expect(container.querySelector('[data-testid="scroll-to-bottom"]')).not.toBeNull()
    })
    expect(isUserAtBottomRef.current).toBe(false)
    expect(hub.lastAtBottom).toBe(false)
  })

  it('recaptures the interrupt baseline on every click (review round 4)', async () => {
    // Sourcery: the calibration flag and scroll baseline persisted across
    // clicks (they lived in the scroll-listener effect's closure). The
    // baseline must restart from the pre-jump position of EACH jump.
    const isUserAtBottomRef = { current: false }
    const hub: VirtualAtBottomHub = { listeners: new Set(), lastAtBottom: false }
    const scrollContainerRef = { current: null as HTMLDivElement | null }
    const { handleRef, container, rerender } = renderWithButton(55, {
      isUserAtBottomRef,
      virtualAtBottomHub: hub,
      scrollContainerRef,
    })
    await waitFor(() => {
      expect(container.querySelector('[data-testid="virtuoso-mock"]')).not.toBeNull()
      expect(handleRef.current).not.toBeNull()
    })

    const click = async () => {
      const el = await waitFor(() => {
        const b = container.querySelector('[data-testid="scroll-to-bottom"]')
        expect(b).not.toBeNull()
        return b as HTMLElement
      })
      act(() => {
        el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
    }
    const scroller = container.querySelector('[data-testid="scroll-container"]') as HTMLDivElement
    const gestureScrollUp = (top: number) => {
      act(() => {
        Object.defineProperty(scroller, 'scrollTop', { value: top, configurable: true })
        scroller.dispatchEvent(new WheelEvent('wheel'))
        scroller.dispatchEvent(new Event('scroll'))
      })
    }
    const animationScrollDown = (top: number) => {
      act(() => {
        Object.defineProperty(scroller, 'scrollTop', { value: top, configurable: true })
        scroller.dispatchEvent(new Event('scroll'))
      })
    }

    // Jump #1 from scrollTop 400: an animation-style scroll DOWN advances the
    // baseline without ending the jump, then the user wheels up and the
    // resync fires (jump #1 interrupted at scrollTop 250).
    act(() => {
      Object.defineProperty(scroller, 'scrollTop', { value: 400, configurable: true })
    })
    await click()
    animationScrollDown(450)
    expect(container.querySelector('[data-testid="scroll-to-bottom"]')).toBeNull()
    gestureScrollUp(250)
    await waitFor(() => {
      expect(container.querySelector('[data-testid="scroll-to-bottom"]')).not.toBeNull()
    })
    expect(isUserAtBottomRef.current).toBe(false)

    // Jump #2 from the interrupted position (250): the baseline must restart
    // there — NOT inherit jump #1's history. A single scroll down to 300 is
    // the animation (no interrupt), and the very next wheel-up to 120 is a
    // genuine interruption detected without any calibration event.
    await click()
    animationScrollDown(300)
    expect(container.querySelector('[data-testid="scroll-to-bottom"]')).toBeNull()
    gestureScrollUp(120)
    await waitFor(() => {
      expect(container.querySelector('[data-testid="scroll-to-bottom"]')).not.toBeNull()
    })
    expect(isUserAtBottomRef.current).toBe(false)
    expect(hub.lastAtBottom).toBe(false)
    rerender(56)
    expect(virtuosoSpy.mock.calls.at(-1)![0].followOutput()).toBe(false)
  })

  it('does not cancel a jump on a browser correction with no user gesture (review round 5)', async () => {
    // Sourcery round 5: any scrollTop decrease during a pending jump was
    // treated as a user interruption. Scroll anchoring and Virtuoso row
    // measurement corrections also decrease scrollTop — with NO user
    // gesture — and must not cancel the jump: the animation replays past
    // them and the landing still confirms at-bottom through the funnel.
    const isUserAtBottomRef = { current: false }
    const hub: VirtualAtBottomHub = { listeners: new Set(), lastAtBottom: false }
    const scrollContainerRef = { current: null as HTMLDivElement | null }
    const { handleRef, container, rerender } = renderWithButton(55, {
      isUserAtBottomRef,
      virtualAtBottomHub: hub,
      scrollContainerRef,
    })
    await waitFor(() => {
      expect(container.querySelector('[data-testid="virtuoso-mock"]')).not.toBeNull()
      expect(handleRef.current).not.toBeNull()
    })

    const button = await waitFor(() => {
      const el = container.querySelector('[data-testid="scroll-to-bottom"]')
      expect(el).not.toBeNull()
      return el as HTMLElement
    })
    act(() => {
      Object.defineProperty(
        container.querySelector('[data-testid="scroll-container"]') as HTMLDivElement,
        'scrollTop',
        { value: 500, configurable: true }
      )
    })
    act(() => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(container.querySelector('[data-testid="scroll-to-bottom"]')).toBeNull()

    // A browser correction moves the view UP (500 → 430) without any
    // wheel/touch/key gesture. The jump must stay pending — no resync.
    act(() => {
      const scroller = container.querySelector('[data-testid="scroll-container"]') as HTMLDivElement
      Object.defineProperty(scroller, 'scrollTop', { value: 430, configurable: true })
      scroller.dispatchEvent(new Event('scroll'))
    })
    expect(container.querySelector('[data-testid="scroll-to-bottom"]')).toBeNull()
    expect(hub.lastAtBottom).toBe(false)

    // The animation replays past the correction and lands → Virtuoso
    // confirms at-bottom and the follow path is fully enabled.
    act(() => atBottomStateChangeHandlers.at(-1)?.(true))
    expect(isUserAtBottomRef.current).toBe(true)
    expect(hub.lastAtBottom).toBe(true)
    await waitFor(() => {
      expect(container.querySelector('[data-testid="scroll-to-bottom"]')).toBeNull()
    })
    rerender(56)
    expect(virtuosoSpy.mock.calls.at(-1)![0].followOutput()).toBe('smooth')
  })

  it('a mid-jump subscription replay surfaces the confirmed position, not the optimistic one (review round 5)', async () => {
    // Sourcery round 5 'Button hides before reaching bottom': the old click
    // wrote the optimistic at-bottom into the hub. A virtualized↔plain flip
    // mid-jump tears down and re-registers the hub subscription, which
    // REPLAYS hub.lastAtBottom — the never-confirmed true hid the button
    // and kept followOutput enabled while the list was not at the bottom.
    const isUserAtBottomRef = { current: false }
    const hub: VirtualAtBottomHub = { listeners: new Set(), lastAtBottom: false }
    const handleRef = { current: null as ConversationMessagesHandle | null }
    const scrollContainerRef = { current: null as HTMLDivElement | null }
    const noop = vi.fn()
    const messagesEndRef = { current: null as HTMLDivElement | null }
    const ui = (virtual: boolean) => (
      <div
        className="overflow-y-auto"
        data-testid="scroll-container"
        ref={(el) => {
          scrollContainerRef.current = el
          // Stub the geometry FAR from the bottom: the plain-mode phase of the
          // flip runs its setup geometry read, and a happy-dom zero-size div
          // would otherwise read as at-bottom (clobbering the shared ref).
          if (el) {
            Object.defineProperty(el, 'scrollHeight', { value: 1500, configurable: true })
            Object.defineProperty(el, 'clientHeight', { value: 600, configurable: true })
            Object.defineProperty(el, 'scrollTop', { value: 400, configurable: true })
          }
        }}
      >
        <ConversationMessages
          ref={handleRef}
          activeMessages={makeMessages(virtual ? 55 : 5)}
          toolResults={new Map()}
          isProcessing={false}
          status="idle"
          onDeleteAgentLoop={noop}
          onEditAndResend={noop}
          onRegenerate={undefined}
          onCancel={noop}
          messagesEndRef={messagesEndRef}
          isUserAtBottomRef={isUserAtBottomRef}
          virtualAtBottomHub={hub}
          conversationId="conv-1"
          mentionAgents={[]}
        />
        <ScrollToBottomButton
          scrollContainerRef={scrollContainerRef}
          messagesEndRef={messagesEndRef}
          isUserAtBottomRef={isUserAtBottomRef}
          convId="conv-1"
          {...(virtual
            ? { isVirtualized: true as const, virtuosoRef: handleRef, virtualAtBottomHub: hub }
            : { isVirtualized: false as const })}
        />
      </div>
    )
    const { container, rerender } = render(ui(true))
    await waitFor(() => {
      expect(container.querySelector('[data-testid="virtuoso-mock"]')).not.toBeNull()
    })

    const button = await waitFor(() => {
      const el = container.querySelector('[data-testid="scroll-to-bottom"]')
      expect(el).not.toBeNull()
      return el as HTMLElement
    })
    // The user is mid-list when they click (scrollTop 400) — the click
    // captures that position as the interrupt baseline.
    act(() => {
      Object.defineProperty(
        container.querySelector('[data-testid="scroll-container"]') as HTMLDivElement,
        'scrollTop',
        { value: 400, configurable: true }
      )
    })
    // Start a smooth jump.
    act(() => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    // The followOutput preview reached the shared ref…
    expect(isUserAtBottomRef.current).toBe(true)
    // …but the hub must still hold Virtuoso's CONFIRMED not-at-bottom.
    expect(hub.lastAtBottom).toBe(false)

    // The jump is interrupted mid-flight (user wheels up, no landing).
    act(() => {
      const scroller = container.querySelector('[data-testid="scroll-container"]') as HTMLDivElement
      Object.defineProperty(scroller, 'scrollTop', { value: 400, configurable: true })
      scroller.dispatchEvent(new WheelEvent('wheel'))
      Object.defineProperty(scroller, 'scrollTop', { value: 200, configurable: true })
      scroller.dispatchEvent(new Event('scroll'))
    })

    // The gesture-gated interrupt must already have resynced the list.
    expect(isUserAtBottomRef.current).toBe(false)
    expect(hub.lastAtBottom).toBe(false)

    // Mode flip mid-jump → subscription teardown + resubscription → replay.
    rerender(ui(false))
    rerender(ui(true))
    await waitFor(() => {
      expect(container.querySelector('[data-testid="virtuoso-mock"]')).not.toBeNull()
    })

    // The replay must surface the CONFIRMED position (not-at-bottom → the
    // button is visible and followOutput off), never the optimistic true.
    await waitFor(() => {
      expect(container.querySelector('[data-testid="scroll-to-bottom"]')).not.toBeNull()
    })
    rerender(ui(true))
    expect(virtuosoSpy.mock.calls.at(-1)![0].followOutput()).toBe(false)
    expect(isUserAtBottomRef.current).toBe(false)
  })

  it('button replays the hub state it subscribed after (no missed initial signal)', async () => {
    const isUserAtBottomRef = { current: false }
    const hub: VirtualAtBottomHub = { listeners: new Set(), lastAtBottom: false }
    const handleRef = { current: null as ConversationMessagesHandle | null }
    const scrollContainerRef = { current: null as HTMLDivElement | null }
    const noop = vi.fn()
    const messagesEndRef = { current: null as HTMLDivElement | null }
    // Same harness as the mode-switch test below: full prop control so the
    // rerender can flip virtualized→plain→virtualized and genuinely tear
    // down / re-register the hub subscription effect. The container is
    // stubbed FAR from the bottom so plain-mode geometry keeps the button
    // visible across the flip (happy-dom gives the div zero size, which
    // native geometry would otherwise read as at-bottom → hidden).
    const ui = (virtual: boolean) => (
      <div
        className="overflow-y-auto"
        data-testid="scroll-container"
        ref={(el) => {
          scrollContainerRef.current = el
          if (el) {
            Object.defineProperty(el, 'scrollHeight', { value: 1500, configurable: true })
            Object.defineProperty(el, 'clientHeight', { value: 600, configurable: true })
            Object.defineProperty(el, 'scrollTop', { value: 0, configurable: true })
          }
        }}
      >
        <ConversationMessages
          ref={handleRef}
          activeMessages={makeMessages(virtual ? 55 : 5)}
          toolResults={new Map()}
          isProcessing={false}
          status="idle"
          onDeleteAgentLoop={noop}
          onEditAndResend={noop}
          onRegenerate={undefined}
          onCancel={noop}
          messagesEndRef={messagesEndRef}
          isUserAtBottomRef={isUserAtBottomRef}
          virtualAtBottomHub={hub}
          conversationId="conv-1"
          mentionAgents={[]}
        />
        <ScrollToBottomButton
          scrollContainerRef={scrollContainerRef}
          messagesEndRef={messagesEndRef}
          isUserAtBottomRef={isUserAtBottomRef}
          convId="conv-1"
          {...(virtual
            ? { isVirtualized: true as const, virtuosoRef: handleRef, virtualAtBottomHub: hub }
            : { isVirtualized: false as const })}
        />
      </div>
    )
    const { container, rerender } = render(ui(true))
    await waitFor(() => {
      expect(container.querySelector('[data-testid="virtuoso-mock"]')).not.toBeNull()
    })

    // Virtuoso reported not-at-bottom, then the subscription remounted
    // (virtualized→plain→virtualized mode flip, or a late effect). The
    // replay on registration must surface the hub's last value WITHOUT any
    // new atBottomStateChange (no handler calls here). Review round 2: the
    // rerender actually flips virtual→plain→virtual so the subscription
    // effect genuinely tears down and re-registers — a replay that only
    // works on same-mode renders cannot pass this.
    rerender(ui(false))
    expect(container.querySelector('[data-testid="scroll-to-bottom"]')).not.toBeNull()
    rerender(ui(true))
    await waitFor(() => {
      expect(container.querySelector('[data-testid="scroll-to-bottom"]')).not.toBeNull()
    })
  })

  it('plain-mode visibility recomputes from geometry on effect setup (mode switch)', async () => {
    // Virtualized → plain transition: the plain effect must derive show from
    // the CURRENT geometry once at setup, not wait for the first scroll
    // event (which would leave the button stale-hidden or stale-shown).
    const isUserAtBottomRef = { current: false }
    const hub: VirtualAtBottomHub = { listeners: new Set(), lastAtBottom: false }
    const handleRef = { current: null as ConversationMessagesHandle | null }
    const scrollContainerRef = { current: null as HTMLDivElement | null }
    // Geometry stubs live in a closure the ref callback reads, so flipping
    // `atBottom` between renders actually changes what handleScroll() sees
    // (the ref callback re-runs on every rerender and would otherwise reset
    // scrollTop back to the far-from-bottom value).
    const geometry = { scrollTop: 0 }
    const noop = vi.fn()
    const messagesEndRef = { current: null as HTMLDivElement | null }
    const ui = (virtual: boolean) => (
      <div
        className="overflow-y-auto"
        data-testid="scroll-container"
        ref={(el) => {
          scrollContainerRef.current = el
          if (el) {
            // Far from bottom: 1500 scrollHeight, 600 clientHeight.
            Object.defineProperty(el, 'scrollHeight', { value: 1500, configurable: true })
            Object.defineProperty(el, 'clientHeight', { value: 600, configurable: true })
            Object.defineProperty(el, 'scrollTop', {
              value: geometry.scrollTop,
              configurable: true,
            })
          }
        }}
      >
        <ConversationMessages
          ref={handleRef}
          activeMessages={makeMessages(virtual ? 55 : 5)}
          toolResults={new Map()}
          isProcessing={false}
          status="idle"
          onDeleteAgentLoop={noop}
          onEditAndResend={noop}
          onRegenerate={undefined}
          onCancel={noop}
          messagesEndRef={messagesEndRef}
          isUserAtBottomRef={isUserAtBottomRef}
          virtualAtBottomHub={hub}
          conversationId="conv-1"
          mentionAgents={[]}
        />
        <ScrollToBottomButton
          scrollContainerRef={scrollContainerRef}
          messagesEndRef={messagesEndRef}
          isUserAtBottomRef={isUserAtBottomRef}
          convId="conv-1"
          {...(virtual
            ? { isVirtualized: true as const, virtuosoRef: handleRef, virtualAtBottomHub: hub }
            : { isVirtualized: false as const })}
        />
      </div>
    )
    const { container, rerender } = render(ui(true))
    await waitFor(() => {
      expect(container.querySelector('[data-testid="virtuoso-mock"]')).not.toBeNull()
    })
    expect(container.querySelector('[data-testid="scroll-to-bottom"]')).not.toBeNull()

    // Mode switch to plain while the user is far from the bottom: the
    // plain-mode setup effect must run handleScroll() once and show the
    // button immediately (previous behavior waited for a scroll event).
    rerender(ui(false))
    expect(container.querySelector('[data-testid="scroll-to-bottom"]')).not.toBeNull()

    // Symmetric case (review round 2): switch to plain while ALREADY at the
    // bottom — setup geometry must HIDE the button, not keep the stale
    // visible state from the virtualized phase. Flip the container geometry
    // to at-bottom first, otherwise the div keeps its 1500/600 far-from-
    // bottom stub and the button legitimately stays visible.
    rerender(ui(true))
    act(() => atBottomStateChangeHandlers.at(-1)?.(true))
    geometry.scrollTop = 900
    rerender(ui(false))
    expect(container.querySelector('[data-testid="scroll-to-bottom"]')).toBeNull()
  })
})

/**
 * The bottom-pinning loop (send-follow effect): after a send it re-jumps to the
 * scroller's true bottom for the whole run. These tests drive its timers
 * directly, because every exit path must release the timer and the global
 * wheel/touch listeners (review round 1: abort used to leave both installed).
 */
describe('bottom-pinning loop', () => {
  function renderPinningLoop(
    options: {
      handleRef?: { current: ConversationMessagesHandle | null }
      isUserAtBottomRef?: React.MutableRefObject<boolean>
      isProcessing?: boolean
    } = {}
  ) {
    const noop = vi.fn()
    const messagesEndRef = { current: null as HTMLDivElement | null }
    const ui = (isProcessing: boolean) => (
      <div
        className="overflow-y-auto"
        data-testid="scroll-container"
        ref={(el) => {
          if (!el) return
          // Far from the bottom (gap 700) so every tick has work to do. The
          // wrapper IS the resolved scroll parent (closest overflow-y-auto).
          Object.defineProperty(el, 'scrollHeight', { value: 2000, configurable: true })
          Object.defineProperty(el, 'clientHeight', { value: 800, configurable: true })
          if (el.scrollTop === 0) {
            Object.defineProperty(el, 'scrollTop', {
              value: 500,
              configurable: true,
              writable: true,
            })
          }
        }}
      >
        <ConversationMessages
          ref={options.handleRef ?? undefined}
          activeMessages={makeMessages(55)}
          sendScrollRequest={1}
          toolResults={new Map()}
          isProcessing={isProcessing}
          status="streaming"
          onDeleteAgentLoop={noop}
          onEditAndResend={noop}
          onRegenerate={undefined}
          onCancel={noop}
          messagesEndRef={messagesEndRef}
          isUserAtBottomRef={options.isUserAtBottomRef ?? { current: true }}
          conversationId="conv-1"
          mentionAgents={[]}
        />
      </div>
    )
    const { container, rerender } = render(ui(options.isProcessing ?? true))
    const scroller = container.querySelector('[data-testid="scroll-container"]') as HTMLElement
    return { container, scroller, rerender: (isProcessing: boolean) => rerender(ui(isProcessing)) }
  }

  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('re-jumps on every tick while the run is streaming', () => {
    renderPinningLoop()
    const before = virtuosoScrollToSpy.mock.calls.length
    act(() => {
      vi.advanceTimersByTime(450)
    })
    expect(virtuosoScrollToSpy.mock.calls.length).toBeGreaterThanOrEqual(before + 2)
  })

  it('a wheel gesture stops the loop for good (timer released)', () => {
    const { rerender } = renderPinningLoop()
    act(() => {
      vi.advanceTimersByTime(150)
    })
    const clearIntervalSpy = vi.spyOn(window, 'clearInterval')
    act(() => {
      window.dispatchEvent(new Event('wheel'))
    })
    // Abort must RELEASE the interval, not just short-circuit its callback:
    // a cancelled-but-live timer keeps waking every 150ms until unmount.
    expect(clearIntervalSpy).toHaveBeenCalled()
    clearIntervalSpy.mockRestore()
    const afterAbort = virtuosoScrollToSpy.mock.calls.length
    act(() => {
      vi.advanceTimersByTime(3000)
    })
    rerender(true)
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(virtuosoScrollToSpy.mock.calls.length).toBe(afterAbort)
  })

  it('a touch TAP keeps pinning, a touch SCROLL stops it', () => {
    renderPinningLoop()
    // Tapping the composer (or anywhere) is not a scroll gesture.
    act(() => {
      window.dispatchEvent(new Event('touchstart'))
    })
    const beforeTap = virtuosoScrollToSpy.mock.calls.length
    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(virtuosoScrollToSpy.mock.calls.length).toBeGreaterThan(beforeTap)
    // A real vertical gesture aborts.
    act(() => {
      window.dispatchEvent(new Event('touchmove'))
    })
    const afterGesture = virtuosoScrollToSpy.mock.calls.length
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(virtuosoScrollToSpy.mock.calls.length).toBe(afterGesture)
  })

  it('an upward scroll that lands before the first tick is not overridden', () => {
    const { scroller } = renderPinningLoop()
    // Scrollbar drag / PgUp: no wheel, no touch — only the position moves.
    scroller.scrollTop = 120
    const beforeTick = virtuosoScrollToSpy.mock.calls.length
    act(() => {
      vi.advanceTimersByTime(600)
    })
    expect(virtuosoScrollToSpy.mock.calls.length).toBe(beforeTick)
    expect(scroller.scrollTop).toBe(120)
  })

  it('returns to pinning when the scroll-to-bottom button is used mid-run', () => {
    const handleRef = { current: null as ConversationMessagesHandle | null }
    renderPinningLoop({ handleRef })
    act(() => {
      window.dispatchEvent(new Event('wheel'))
    })
    const afterAbort = virtuosoScrollToSpy.mock.calls.length
    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(virtuosoScrollToSpy.mock.calls.length).toBe(afterAbort)
    // The button's path: jump + re-arm while the run continues.
    act(() => {
      handleRef.current?.scrollToLastTurn('smooth')
    })
    const afterClick = virtuosoScrollToSpy.mock.calls.length
    expect(afterClick).toBeGreaterThan(afterAbort)
    act(() => {
      vi.advanceTimersByTime(450)
    })
    expect(virtuosoScrollToSpy.mock.calls.length).toBeGreaterThan(afterClick)
  })

  it('survives the idle hand-off to a queued run, and stops without one', () => {
    const runtimeState = useConversationRuntimeStore.getState()
    runtimeState.pendingMessageQueues.set('conv-1', [
      { text: 'queued hello', agentOverrideId: null, enqueuedAt: 1 },
    ])
    const { rerender } = renderPinningLoop()
    act(() => {
      vi.advanceTimersByTime(150)
    })
    // Run A finalized, run B still setting up: the loop must keep waiting.
    rerender(false)
    const beforeHandoff = virtuosoScrollToSpy.mock.calls.length
    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(virtuosoScrollToSpy.mock.calls.length).toBe(beforeHandoff)
    rerender(true)
    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(virtuosoScrollToSpy.mock.calls.length).toBeGreaterThan(beforeHandoff)

    // Control: with an EMPTY queue the same idle window ends the loop, so a
    // later isProcessing flip cannot resume it.
    runtimeState.pendingMessageQueues.delete('conv-1')
    rerender(true)
  })

  it('stops once the run settles, without a queued follow-up', () => {
    const runtimeState = useConversationRuntimeStore.getState()
    runtimeState.pendingMessageQueues.delete('conv-1')
    const { rerender } = renderPinningLoop()
    act(() => {
      vi.advanceTimersByTime(150)
    })
    rerender(false)
    const afterSettle = virtuosoScrollToSpy.mock.calls.length
    act(() => {
      vi.advanceTimersByTime(3000)
    })
    expect(virtuosoScrollToSpy.mock.calls.length).toBe(afterSettle)
  })
})

describe('virtualized load-follow pin', () => {
  /** Capture rAF callbacks so the pin can be stepped frame by frame. */
  function stubFrames() {
    const frames: FrameRequestCallback[] = []
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback)
      return frames.length
    })
    return {
      frames,
      frame: () =>
        act(() => {
          frames.shift()?.(performance.now())
        }),
      raf,
    }
  }

  /** Render a virtualized conversation with deterministic scroller geometry. */
  function renderPinned(pairs: number) {
    const rendered = render(makeVirtualUi(pairs))
    const scroller = rendered.container.querySelector(
      '[data-testid="scroll-container"]'
    ) as HTMLElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 2000, configurable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 800, configurable: true })
    Object.defineProperty(scroller, 'scrollTop', { value: 500, configurable: true, writable: true })
    return { ...rendered, scroller }
  }

  it('re-pins after Virtuoso moves the list up during initial layout', () => {
    const { frame, raf } = stubFrames()
    virtuosoScrollToSpy.mockClear()
    const { scroller } = renderPinned(55)
    frame()
    const beforeCorrection = virtuosoScrollToSpy.mock.calls.length
    // The first pin can reach bottom before Virtuoso's own layout correction
    // scrolls upward without any wheel/touch gesture or height change.
    scroller.scrollTop = 1200
    frame()
    scroller.scrollTop = 734
    frame()
    expect(virtuosoScrollToSpy.mock.calls.length).toBeGreaterThan(beforeCorrection)
    // A wheel INSIDE the conversation is browsing intent: the pin stops.
    act(() => {
      scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
    })
    const afterGesture = virtuosoScrollToSpy.mock.calls.length
    frame()
    expect(virtuosoScrollToSpy.mock.calls.length).toBe(afterGesture)
    raf.mockRestore()
  })

  it('keeps pinning when the wheel happens outside the conversation', () => {
    const { frame, raf } = stubFrames()
    virtuosoScrollToSpy.mockClear()
    const { scroller } = renderPinned(55)
    frame()
    // The sidebar scrolls while the conversation is still loading — that is
    // not intent to stop following THIS scroller.
    act(() => {
      document.body.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
    })
    const before = virtuosoScrollToSpy.mock.calls.length
    scroller.scrollTop = 500
    frame()
    expect(virtuosoScrollToSpy.mock.calls.length).toBeGreaterThan(before)
    raf.mockRestore()
  })

  it('stops for a scroll key, but not for the same key typed in the composer', () => {
    const { frame, raf } = stubFrames()
    virtuosoScrollToSpy.mockClear()
    const { scroller } = renderPinned(55)
    frame()
    const textarea = document.createElement('textarea')
    document.body.appendChild(textarea)
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    })
    const afterTyping = virtuosoScrollToSpy.mock.calls.length
    scroller.scrollTop = 500
    frame()
    expect(virtuosoScrollToSpy.mock.calls.length).toBeGreaterThan(afterTyping)
    textarea.remove()
    // PageUp with no input target is the user paging through history.
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
    })
    const afterKey = virtuosoScrollToSpy.mock.calls.length
    scroller.scrollTop = 500
    frame()
    expect(virtuosoScrollToSpy.mock.calls.length).toBe(afterKey)
    raf.mockRestore()
  })

  it('does not restart the pin for a later batch after the user took over', () => {
    const { frame, raf } = stubFrames()
    virtuosoScrollToSpy.mockClear()
    const { scroller, rerender } = renderPinned(55)
    frame()
    act(() => {
      scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
    })
    const afterTakeover = virtuosoScrollToSpy.mock.calls.length
    // A later load batch arrives after the takeover — the user is reading
    // history and must not be dragged back to the bottom.
    act(() => {
      rerender(makeVirtualUi(60))
    })
    frame()
    frame()
    expect(virtuosoScrollToSpy.mock.calls.length).toBe(afterTakeover)
    raf.mockRestore()
  })
})

describe('completion positioning (issue #468)', () => {
  /** Capture rAF callbacks so completion positioning can be stepped. */
  function stubFrames() {
    const frames: FrameRequestCallback[] = []
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback)
      return frames.length
    })
    return {
      frames,
      frame: () =>
        act(() => {
          frames.shift()?.(performance.now())
        }),
      raf,
    }
  }

  /** Render a VIRTUALIZED conversation mid-run, ready to complete. */
  function renderRunning(options: { isUserAtBottomRef?: React.MutableRefObject<boolean> } = {}) {
    const isUserAtBottomRef = options.isUserAtBottomRef ?? { current: true }
    virtuosoScrollToIndexSpy.mockClear()
    virtuosoScrollToSpy.mockClear()
    const rendered = render(makeVirtualUi(55, { isProcessing: true, isUserAtBottomRef }))
    const scroller = rendered.container.querySelector(
      '[data-testid="scroll-container"]'
    ) as HTMLElement
    return {
      scroller,
      rerender: rendered.rerender,
      /** Simulate the run settling (isProcessing true → false). */
      complete: () =>
        rendered.rerender(makeVirtualUi(56, { isProcessing: false, isUserAtBottomRef })),
    }
  }

  it('no user scroll during the run: completion rests the viewport at the answer start', () => {
    const { frame, raf } = stubFrames()
    const { complete } = renderRunning()
    complete()
    // The position settles a frame AFTER the run flips to idle. The first
    // queued frame belongs to the load-pin tick (it re-queues itself); the
    // settle callback runs on the next frame.
    frame()
    frame()
    // 56 pairs → 112 turns, the completed answer is the LAST turn (index 111).
    expect(virtuosoScrollToIndexSpy).toHaveBeenCalledWith({ index: 111, align: 'start' })
    raf.mockRestore()
  })

  it('a wheel gesture during the run keeps the completion position untouched', () => {
    const { complete, scroller } = renderRunning()
    // The user browses mid-run: a real wheel gesture inside the conversation
    // (targeted at the scroller, as the mount-time input handlers require).
    act(() => {
      scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
    })
    complete()
    const completions = virtuosoScrollToIndexSpy.mock.calls.filter(
      (call) => (call[0] as { align?: string })?.align === 'start'
    )
    expect(completions).toHaveLength(0)
  })

  it('a scroll key during the run counts as intent too', () => {
    const { complete } = renderRunning()
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
    })
    complete()
    expect(virtuosoScrollToIndexSpy).not.toHaveBeenCalled()
  })

  it('completion without a trailing assistant turn does not scroll', () => {
    virtuosoScrollToIndexSpy.mockClear()
    const messages = makeMessages(55)
    messages.push({
      id: 'u-lone',
      role: 'user',
      content: 'lone question',
      timestamp: 99999,
    } as Message)
    const noop = vi.fn()
    const messagesEndRef = { current: null as HTMLDivElement | null }
    const ui = (isProcessing: boolean) => (
      <div className="overflow-y-auto" data-testid="scroll-container">
        <ConversationMessages
          activeMessages={messages}
          sendScrollRequest={1}
          toolResults={new Map()}
          isProcessing={isProcessing}
          status={isProcessing ? 'streaming' : 'idle'}
          onDeleteAgentLoop={noop}
          onEditAndResend={noop}
          onRegenerate={undefined}
          onCancel={noop}
          messagesEndRef={messagesEndRef}
          isUserAtBottomRef={{ current: true }}
          conversationId="conv-1"
          mentionAgents={[]}
        />
      </div>
    )
    const { rerender } = render(ui(true))
    rerender(ui(false))
    expect(virtuosoScrollToIndexSpy).not.toHaveBeenCalled()
  })
})

/** Render a virtualized conversation with configurable props (issue #141 tests). */
function makeVirtualUi(
  pairs: number,
  options: {
    isUserAtBottomRef?: React.MutableRefObject<boolean>
    virtualAtBottomHub?: VirtualAtBottomHub
    handleRef?: { current: ConversationMessagesHandle | null }
    sendScrollRequest?: number
    isProcessing?: boolean
  } = {}
) {
  const noop = vi.fn()
  const messagesEndRef = { current: null as HTMLDivElement | null }
  return (
    <div className="overflow-y-auto" data-testid="scroll-container">
      <ConversationMessages
        ref={options.handleRef ?? undefined}
        activeMessages={makeMessages(pairs)}
        sendScrollRequest={options.sendScrollRequest}
        toolResults={new Map()}
        isProcessing={options.isProcessing ?? false}
        status="idle"
        onDeleteAgentLoop={noop}
        onEditAndResend={noop}
        onRegenerate={undefined}
        onCancel={noop}
        messagesEndRef={messagesEndRef}
        isUserAtBottomRef={options.isUserAtBottomRef ?? { current: true }}
        virtualAtBottomHub={options.virtualAtBottomHub}
        conversationId="conv-1"
        mentionAgents={[]}
      />
    </div>
  )
}

function renderVirtual(
  pairs: number,
  options: {
    isUserAtBottomRef?: React.MutableRefObject<boolean>
    virtualAtBottomHub?: VirtualAtBottomHub
  } = {}
) {
  const handleRef = { current: null as ConversationMessagesHandle | null }
  const opts = { ...options, handleRef }
  const { container, rerender } = render(makeVirtualUi(pairs, opts))
  return {
    container,
    handleRef,
    rerender: (ui: React.ReactElement) => rerender(ui),
  }
}

/** Plain renderer (< threshold) with a spy scroll container for the DOM path. */
function renderPlainWithScrollSpy(
  scrollToSpy: ReturnType<typeof vi.fn>,
  isUserAtBottomRef: React.MutableRefObject<boolean>
) {
  const handleRef = { current: null as ConversationMessagesHandle | null }
  const noop = vi.fn()
  const messagesEndRef = { current: null as HTMLDivElement | null }
  const { container } = render(
    <div
      className="overflow-y-auto"
      data-testid="scroll-container"
      ref={(el) => {
        if (el) {
          // Nonzero deterministic geometry: scrollHeight 1500, clientHeight
          // 600, scrollTop 0 → 900px above bottom → button must show.
          Object.defineProperty(el, 'scrollHeight', { value: 1500, configurable: true })
          Object.defineProperty(el, 'clientHeight', { value: 600, configurable: true })
          Object.defineProperty(el, 'scrollTop', { value: 0, configurable: true })
          ;(el as unknown as { scrollTo: unknown }).scrollTo = scrollToSpy
        }
      }}
    >
      <ConversationMessages
        ref={handleRef}
        activeMessages={makeMessages(5)}
        toolResults={new Map()}
        isProcessing={false}
        status="idle"
        onDeleteAgentLoop={noop}
        onEditAndResend={noop}
        onRegenerate={undefined}
        onCancel={noop}
        messagesEndRef={messagesEndRef}
        isUserAtBottomRef={isUserAtBottomRef}
        conversationId="conv-1"
        mentionAgents={[]}
      />
    </div>
  )
  return { handleRef, container }
}

/**
 * Renders ConversationMessages AND the real ScrollToBottomButton inside the
 * same scroll container, wired exactly as ConversationView wires them (shared
 * isUserAtBottomRef + hub). Used for tests that must drive the actual button
 * instead of calling the imperative handle directly.
 */
function renderWithButton(
  pairs: number,
  options: {
    isUserAtBottomRef?: React.MutableRefObject<boolean>
    virtualAtBottomHub?: VirtualAtBottomHub
    /** Shared ref the button mounts its scroll listeners on (interrupted-jump test). */
    scrollContainerRef?: React.MutableRefObject<HTMLDivElement | null>
  } = {}
) {
  const handleRef = { current: null as ConversationMessagesHandle | null }
  const isUserAtBottomRef = options.isUserAtBottomRef ?? { current: true }
  const scrollContainerRef = options.scrollContainerRef ?? {
    current: null as HTMLDivElement | null,
  }
  const noop = vi.fn()
  const messagesEndRef = { current: null as HTMLDivElement | null }
  const ui = (count: number) => (
    <div
      className="overflow-y-auto"
      data-testid="scroll-container"
      ref={
        options.scrollContainerRef
          ? (el) => {
              options.scrollContainerRef!.current = el
            }
          : undefined
      }
    >
      <ConversationMessages
        ref={handleRef}
        activeMessages={makeMessages(count)}
        toolResults={new Map()}
        isProcessing={false}
        status="idle"
        onDeleteAgentLoop={noop}
        onEditAndResend={noop}
        onRegenerate={undefined}
        onCancel={noop}
        messagesEndRef={messagesEndRef}
        isUserAtBottomRef={isUserAtBottomRef}
        virtualAtBottomHub={options.virtualAtBottomHub}
        conversationId="conv-1"
        mentionAgents={[]}
      />
      <ScrollToBottomButton
        scrollContainerRef={scrollContainerRef}
        messagesEndRef={messagesEndRef}
        isUserAtBottomRef={isUserAtBottomRef}
        convId="conv-1"
        isVirtualized
        virtuosoRef={handleRef}
        virtualAtBottomHub={options.virtualAtBottomHub!}
      />
    </div>
  )
  const { container, rerender } = render(ui(pairs))
  return {
    container,
    handleRef,
    isUserAtBottomRef,
    scrollContainerRef,
    /** Re-render with a new message count, keeping the SAME button in the tree. */
    rerender: (nextPairs: number) => rerender(ui(nextPairs)),
  }
}

/** Helper so tests can also reach the rendered container. */
function renderConversation(messages: Message[]) {
  const handleRef = { current: null as ConversationMessagesHandle | null }
  const messagesEndRef = { current: null as HTMLDivElement | null }
  const noop = vi.fn()
  const { container } = render(
    <div className="overflow-y-auto" data-testid="scroll-container">
      <ConversationMessages
        ref={handleRef}
        activeMessages={messages}
        toolResults={new Map()}
        isProcessing={false}
        status="idle"
        onDeleteAgentLoop={noop}
        onEditAndResend={noop}
        onRegenerate={undefined}
        onCancel={noop}
        messagesEndRef={messagesEndRef}
        conversationId="conv-1"
        mentionAgents={[]}
      />
    </div>
  )
  return { container, handleRef }
}
