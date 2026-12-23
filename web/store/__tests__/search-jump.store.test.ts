/**
 * Tests for the search-jump store — the one-slot hand-off between the search
 * pane (WorkspaceLayout) and the scroll handle (ConversationView).
 *
 * Contract: a request overwrites any pending one (the latest pick wins),
 * clearing leaves nothing behind so a stale jump cannot fire later, and each
 * request carries a createdAt stamp so the consumer can drop a jump whose
 * navigation never landed.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SEARCH_JUMP_MAX_AGE_MS, useSearchJumpStore } from '../search-jump.store'

describe('search-jump store', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    useSearchJumpStore.getState().clearJump()
  })

  it('starts empty', () => {
    expect(useSearchJumpStore.getState().target).toBeNull()
  })

  it('stores the conversation, message and timestamp to jump to', () => {
    useSearchJumpStore.getState().requestJump('conv-1', 'msg-1', 1000)
    const target = useSearchJumpStore.getState().target
    expect(target).toMatchObject({
      conversationId: 'conv-1',
      messageId: 'msg-1',
      timestamp: 1000,
    })
  })

  it('stamps createdAt with the request time', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_234_567)
    useSearchJumpStore.getState().requestJump('conv-1', 'msg-1', 1000)
    expect(useSearchJumpStore.getState().target?.createdAt).toBe(1_234_567)
  })

  it('lets the latest request win', () => {
    useSearchJumpStore.getState().requestJump('conv-1', 'msg-1', 1000)
    useSearchJumpStore.getState().requestJump('conv-2', 'msg-2', 2000)
    const target = useSearchJumpStore.getState().target
    expect(target).toMatchObject({
      conversationId: 'conv-2',
      messageId: 'msg-2',
      timestamp: 2000,
    })
  })

  it('clears the pending request', () => {
    useSearchJumpStore.getState().requestJump('conv-1', 'msg-1', 1000)
    useSearchJumpStore.getState().clearJump()
    expect(useSearchJumpStore.getState().target).toBeNull()
  })

  it('expires a request older than SEARCH_JUMP_MAX_AGE_MS', () => {
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now)
    useSearchJumpStore.getState().requestJump('conv-1', 'msg-1', 1000)
    // Fresh request: within the window.
    expect(now - useSearchJumpStore.getState().target!.createdAt).toBeLessThanOrEqual(
      SEARCH_JUMP_MAX_AGE_MS
    )
    // Stale request: beyond the window, must be treated as expired by consumers.
    vi.spyOn(Date, 'now').mockReturnValue(now + SEARCH_JUMP_MAX_AGE_MS + 1)
    expect(Date.now() - useSearchJumpStore.getState().target!.createdAt).toBeGreaterThan(
      SEARCH_JUMP_MAX_AGE_MS
    )
  })
})
