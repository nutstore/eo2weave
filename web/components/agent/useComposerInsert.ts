/**
 * useComposerInsert — consume a pending "insert reference into the composer"
 * request written by surfaces outside the composer (sidebar root-row context
 * menu → `useComposerInsertStore`).
 *
 * One-shot: the request is cleared after the chip was inserted, or dropped
 * when it is older than `COMPOSER_INSERT_MAX_AGE_MS` so it can never land on a
 * much later conversation. Call it from the component that owns the composer
 * ref (ConversationView or WelcomeScreen); the ref is attached before parent
 * effects run, so the handle is available on the first effect pass.
 */

import { useEffect, type RefObject } from 'react'
import { COMPOSER_INSERT_MAX_AGE_MS, useComposerInsertStore } from '@/store/composer-insert.store'
import type { AgentRichInputHandle } from './AgentRichInput'

export function useComposerInsert(richInputRef: RefObject<AgentRichInputHandle | null>): void {
  const request = useComposerInsertStore((s) => s.request)
  const clearInsert = useComposerInsertStore((s) => s.clearInsert)

  useEffect(() => {
    if (!request) return
    if (Date.now() - request.createdAt > COMPOSER_INSERT_MAX_AGE_MS) {
      clearInsert()
      return
    }
    const handle = richInputRef.current
    // Composer not mounted (yet): keep the request pending — mounting will
    // re-run this effect — until it expires.
    if (!handle) return
    handle.insertMention({ path: request.mentionPath, name: request.mentionName })
    clearInsert()
  }, [request, clearInsert, richInputRef])
}
