/**
 * useComposerInsert — consume a pending "insert reference into the composer"
 * request written by surfaces outside the composer (sidebar root-row context
 * menu → `useComposerInsertStore`).
 *
 * One-shot: the request is cleared after the chip was inserted, or dropped
 * when it is older than `COMPOSER_INSERT_MAX_AGE_MS` so it can never land on a
 * much later conversation. Call it from the component that owns the composer
 * ref (ConversationView or WelcomeScreen). The handle can precede the TipTap
 * editor, so keep retrying briefly until the insert actually succeeds.
 */

import { useEffect, useRef, useState, type RefObject } from 'react'
import { COMPOSER_INSERT_MAX_AGE_MS, useComposerInsertStore } from '@/store/composer-insert.store'
import type { AgentRichInputHandle } from './AgentRichInput'

/** How long to wait between attempts while the editor is not attached yet. */
const INSERT_RETRY_DELAY_MS = 150

export function useComposerInsert(
  richInputRef: RefObject<AgentRichInputHandle | null>,
  conversationId: string | null
): void {
  const request = useComposerInsertStore((s) => s.request)
  const clearInsert = useComposerInsertStore((s) => s.clearInsert)
  // Bumped when an insert attempt found the composer not ready, so the effect
  // re-runs — its deps cannot see the editor attaching from the outside.
  const [retryTick, setRetryTick] = useState(0)
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!request) return
    if (Date.now() - request.createdAt > COMPOSER_INSERT_MAX_AGE_MS) {
      clearInsert()
      return
    }
    // A pending request survives a conversation switch (the store is global);
    // drop it when it was meant for another conversation so it can never be
    // consumed by the wrong composer.
    if ((request.conversationId ?? null) !== (conversationId ?? null)) {
      clearInsert()
      return
    }
    const handle = richInputRef.current
    // insertMention returns false when the editor is not attached yet
    // (immediatelyRender: false, or a conversation-switch remount): keep the
    // request pending and retry shortly instead of consuming it silently.
    if (handle && handle.insertMention({ path: request.mentionPath, name: request.mentionName })) {
      clearInsert()
      return
    }
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null
      setRetryTick((t) => t + 1)
    }, INSERT_RETRY_DELAY_MS)
    return () => {
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current)
        retryTimerRef.current = null
      }
    }
  }, [request, clearInsert, richInputRef, conversationId, retryTick])
}
