'use client'

/**
 * useFollowedTab — the page the side panel is currently following.
 *
 * Page context follows the user's ACTIVE tab (see resolvePageContextTab in the
 * extension background), not the tab the panel was launched on. Two surfaces
 * need that answer and they must never disagree:
 *
 *   - ActiveTabIndicator — the chip above the composer.
 *   - The 豆瓣 prompt starters — which must appear whenever the CURRENT page is
 *     豆瓣, not only when the panel was opened there.
 *
 * Polling (not a push channel): the extension has no "active tab changed"
 * push to web pages, and the pull is cheap (one executeScript round-trip).
 *
 * The poll is a module-level SINGLETON shared by every consumer: two components
 * mounting this hook must not double the bridge traffic. It starts on the first
 * subscriber and stops on the last, and it pauses while the document is hidden
 * (the panel is not being looked at).
 */

import { useEffect, useState } from 'react'

export interface FollowedTabInfo {
  title: string | null
  url: string | null
  /** Text the user has selected on that page, if the provider reports it. */
  selectedText: string | null
}

const POLL_INTERVAL_MS = 2000

/** Last committed reading, shared by every consumer. */
let current: FollowedTabInfo | null = null
const listeners = new Set<(info: FollowedTabInfo | null) => void>()
let timer: ReturnType<typeof setTimeout> | null = null
let polling = false

function emit(next: FollowedTabInfo | null): void {
  current = next
  for (const listener of listeners) listener(next)
}

function readFollowedTab(): Promise<FollowedTabInfo | null> {
  const agentWeb = (
    globalThis as {
      __agentWeb?: {
        fetchBoundPageContext?: (binding: string) => Promise<
          { url?: unknown; title?: unknown; selectedText?: unknown } | null
        >
      }
    }
  ).__agentWeb
  const fetchContext = agentWeb?.fetchBoundPageContext
  // Dynamic import: keeps this module out of the non-side-panel graph and
  // avoids a circular import at module-eval time.
  return import('@/agent/workspace-assistant-context').then(async ({ getSidePanelBindingId }) => {
    const binding = getSidePanelBindingId()
    if (!fetchContext || !binding) return null
    try {
      const ctx = await fetchContext(binding)
      if (!ctx || typeof ctx !== 'object') return null
      const pick = (key: 'url' | 'title' | 'selectedText'): string | null => {
        const value = (ctx as Record<string, unknown>)[key]
        return typeof value === 'string' && value ? value : null
      }
      return { url: pick('url'), title: pick('title'), selectedText: pick('selectedText') }
    } catch {
      return null
    }
  })
}

function stopPolling(): void {
  polling = false
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
}

function startPolling(): void {
  if (polling) return
  polling = true
  const tick = async (): Promise<void> => {
    if (!polling) return
    if (document.visibilityState === 'visible') {
      const next = await readFollowedTab()
      // The last subscriber may have unmounted while the bridge call was in
      // flight — publishing then would wake a torn-down tree.
      if (!polling) return
      // Only publish real changes: a fresh object every 2s would re-render
      // every consumer for nothing.
      if (next && (next.url !== current?.url || next.title !== current?.title)) {
        emit(next)
      }
    }
    if (polling) timer = setTimeout(() => void tick(), POLL_INTERVAL_MS)
  }
  void tick()
}

/**
 * The followed page, or `null` while unknown / outside side-panel mode.
 *
 * Returns the shared reading — callers must treat it as read-only.
 */
export function useFollowedTab(): FollowedTabInfo | null {
  const [info, setInfo] = useState<FollowedTabInfo | null>(current)

  useEffect(() => {
    let active = true
    void import('@/agent/workspace-assistant-context').then(({ isSidePanelMode }) => {
      if (!active || !isSidePanelMode()) return
      listeners.add(setInfo)
      // A consumer that mounts later inherits the reading already in flight.
      if (current) setInfo(current)
      startPolling()
    })
    return () => {
      active = false
      listeners.delete(setInfo)
      if (listeners.size === 0) stopPolling()
    }
  }, [])

  return info
}

/** Test seam: forget the shared reading and stop the poller. */
export function __resetFollowedTabForTests(): void {
  listeners.clear()
  stopPolling()
  current = null
}
