/**
 * Composer Insert Store — carries an "insert this reference into the composer"
 * request from surfaces that live OUTSIDE the composer (the sidebar root-row
 * context menu) to whichever composer is mounted (ConversationView or
 * WelcomeScreen).
 *
 * Mirrors `search-jump.store.ts`: a one-shot request written by the sidebar,
 * consumed once by the mounted composer (which inserts a `#` fileMention chip
 * via `AgentRichInputHandle.insertMention`) and then cleared. Only the
 * reference is inserted — no prompt text is prefilled, so the user stays the
 * one who decides what to ask.
 */

import { create } from 'zustand'

export interface ComposerInsertRequest {
  /** `#` reference path to insert (for a mounted root: its workspace name) */
  mentionPath: string
  /** Chip label; the path is used when omitted */
  mentionName?: string
  /** Conversation the requester targeted; consumers drop mismatched targets. */
  conversationId: string | null
  /** When the request was made (Date.now()); consumers drop stale targets. */
  createdAt: number
}

interface ComposerInsertState {
  request: ComposerInsertRequest | null
  /** Request a `#` reference insert; overwrites any pending request. */
  requestMention: (
    mentionPath: string,
    mentionName?: string,
    conversationId?: string | null
  ) => void
  /** Drop the pending request (after it was applied, or when abandoned). */
  clearInsert: () => void
}

/** A request whose composer never mounted stops firing after this long. */
export const COMPOSER_INSERT_MAX_AGE_MS = 10_000

export const useComposerInsertStore = create<ComposerInsertState>((set) => ({
  request: null,
  requestMention: (mentionPath, mentionName, conversationId = null) =>
    set({ request: { mentionPath, mentionName, conversationId, createdAt: Date.now() } }),
  clearInsert: () => set({ request: null }),
}))
