/**
 * Tests for the search-jump store — the one-slot hand-off between the search
 * pane (WorkspaceLayout) and the scroll handle (ConversationView).
 *
 * Contract: a request overwrites any pending one (the latest pick wins), and
 * clearing leaves nothing behind so a stale jump cannot fire later.
 */

import { beforeEach, describe, expect, it } from 'vitest'
import { useSearchJumpStore } from '../search-jump.store'

describe('search-jump store', () => {
  beforeEach(() => {
    useSearchJumpStore.getState().clearJump()
  })

  it('starts empty', () => {
    expect(useSearchJumpStore.getState().target).toBeNull()
  })

  it('stores the conversation, message and timestamp to jump to', () => {
    useSearchJumpStore.getState().requestJump('conv-1', 'msg-1', 1000)
    expect(useSearchJumpStore.getState().target).toEqual({
      conversationId: 'conv-1',
      messageId: 'msg-1',
      timestamp: 1000,
    })
  })

  it('lets the latest request win', () => {
    useSearchJumpStore.getState().requestJump('conv-1', 'msg-1', 1000)
    useSearchJumpStore.getState().requestJump('conv-2', 'msg-2', 2000)
    expect(useSearchJumpStore.getState().target).toEqual({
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
})
