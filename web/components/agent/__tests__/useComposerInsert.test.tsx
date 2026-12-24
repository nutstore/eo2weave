/**
 * Contract tests for useComposerInsert — the consumer half of the
 * "reference in chat" bridge: the sidebar root-row context menu writes a
 * request into `useComposerInsertStore`, the mounted composer's owner
 * (ConversationView / WelcomeScreen) applies it once via
 * `AgentRichInputHandle.insertMention` and clears it.
 */
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { COMPOSER_INSERT_MAX_AGE_MS, useComposerInsertStore } from '@/store/composer-insert.store'
import { useComposerInsert } from '../useComposerInsert'
import type { AgentRichInputHandle } from '../AgentRichInput'

function makeRef(handle: Partial<AgentRichInputHandle> | null) {
  return { current: handle as AgentRichInputHandle | null }
}

describe('useComposerInsert', () => {
  beforeEach(() => {
    useComposerInsertStore.getState().clearInsert()
  })

  it('inserts the pending reference into the composer and clears the request', () => {
    const insertMention = vi.fn()
    renderHook(() => useComposerInsert(makeRef({ insertMention })))

    act(() => {
      useComposerInsertStore.getState().requestMention('我的坚果云', '我的坚果云')
    })

    expect(insertMention).toHaveBeenCalledWith({ path: '我的坚果云', name: '我的坚果云' })
    expect(useComposerInsertStore.getState().request).toBeNull()
  })

  it('passes name as undefined when only the path was queued', () => {
    const insertMention = vi.fn()
    renderHook(() => useComposerInsert(makeRef({ insertMention })))

    act(() => {
      useComposerInsertStore.getState().requestMention('photos')
    })

    expect(insertMention).toHaveBeenCalledWith({ path: 'photos', name: undefined })
  })

  it('drops a stale request without touching the composer', () => {
    const insertMention = vi.fn()
    renderHook(() => useComposerInsert(makeRef({ insertMention })))

    act(() => {
      useComposerInsertStore.setState({
        request: {
          mentionPath: 'photos',
          createdAt: Date.now() - COMPOSER_INSERT_MAX_AGE_MS - 1,
        },
      })
    })

    expect(insertMention).not.toHaveBeenCalled()
    expect(useComposerInsertStore.getState().request).toBeNull()
  })

  it('keeps the request pending while the composer is not mounted yet', () => {
    renderHook(() => useComposerInsert(makeRef(null)))

    act(() => {
      useComposerInsertStore.getState().requestMention('photos')
    })

    expect(useComposerInsertStore.getState().request?.mentionPath).toBe('photos')
  })
})
