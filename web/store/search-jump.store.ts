/**
 * Search Jump Store — carries a "scroll to this message" request from the global
 * search pane to the conversation view.
 *
 * The pane lives in WorkspaceLayout while the scroll handle lives inside
 * ConversationMessages, and the pick usually navigates (router.replace) to
 * another conversation first. The request therefore has to survive a
 * conversation switch: the pane writes the target, ConversationView consumes it
 * once the target conversation's messages are loaded, then clears it.
 */

import { create } from 'zustand'

export interface SearchJumpTarget {
  conversationId: string
  messageId: string
  /**
   * Message time, used as a fallback anchor: tool / system messages never become
   * a rendered turn, so the id alone cannot always be resolved.
   */
  timestamp: number
  /** When the request was picked (Date.now()); consumers drop stale targets. */
  createdAt: number
}

interface SearchJumpState {
  target: SearchJumpTarget | null
  /** Request a jump; overwrites any pending request. */
  requestJump: (conversationId: string, messageId: string, timestamp: number) => void
  /** Drop the pending request (after it was applied, or when abandoned). */
  clearJump: () => void
}

/** A jump whose navigation never landed stops firing after this long. */
export const SEARCH_JUMP_MAX_AGE_MS = 5000

export const useSearchJumpStore = create<SearchJumpState>((set) => ({
  target: null,
  requestJump: (conversationId, messageId, timestamp) =>
    set({ target: { conversationId, messageId, timestamp, createdAt: Date.now() } }),
  clearJump: () => set({ target: null }),
}))
