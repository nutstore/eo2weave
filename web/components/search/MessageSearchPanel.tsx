/**
 * MessageSearchPanel - Discord-style global message search, as a right-hand pane.
 *
 * Searches every conversation in every project (message level, not just
 * titles), shows a snippet with the match highlighted, and jumps to that
 * message when a result is picked.
 *
 * Rendered in the layout's right split slot (resizable, push-squeeze) on
 * desktop and inside a Drawer on narrow viewports — never as a modal, so the
 * transcript stays visible next to the results.
 *
 * Query syntax is handled by `parseSearchQuery` (from:/in:/before:/after:), and
 * the chips above the list are just a convenience view over the same syntax —
 * toggling a chip rewrites the `from:` token in the input.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Search, Loader2, X, MessageSquare } from 'lucide-react'
import { useT } from '@/i18n'
import { searchMessages, type MessageSearchHit } from '@/services/search/message-search'
import {
  isEmptySearchQuery,
  parseSearchQuery,
  type ParsedSearchQuery,
  type SearchRole,
} from '@/services/search/search-query'

interface MessageSearchPanelProps {
  open: boolean
  onClose: () => void
  /** Called when the user picks a result (Enter or click). */
  onSelectHit: (hit: MessageSearchHit) => void
  /** The mobile Drawer supplies its own header — hide ours there. */
  showHeader?: boolean
  /**
   * Project the search is scoped to. The pane never searches across projects:
   * a hit from another project cannot be opened without switching projects.
   */
  projectId?: string | null
  /** Scope to standalone chats (the /chats space has no project). */
  directOnly?: boolean
}

const DEBOUNCE_MS = 200
const RESULT_LIMIT = 30

function formatTimestamp(timestamp: number): string {
  const date = new Date(timestamp)
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  if (sameDay) return time
  const day = date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
  return `${day} ${time}`
}

function formatDay(timestamp: number): string {
  const date = new Date(timestamp)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/** Rebuild the query string so the chips and the input stay one source of truth. */
function withRole(parsed: ParsedSearchQuery, role: SearchRole | null): string {
  const parts: string[] = []
  if (parsed.text) parts.push(parsed.text)
  if (role) parts.push(`from:${role === 'user' ? 'me' : 'ai'}`)
  if (parsed.scope) parts.push(`in:"${parsed.scope}"`)
  if (parsed.after !== null) parts.push(`after:${formatDay(parsed.after)}`)
  if (parsed.before !== null) parts.push(`before:${formatDay(parsed.before)}`)
  return parts.join(' ')
}

export function MessageSearchPanel({
  open,
  onClose,
  onSelectHit,
  showHeader = true,
  projectId = null,
  directOnly = false,
}: MessageSearchPanelProps) {
  const t = useT()
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<MessageSearchHit[]>([])
  const [isSearching, setIsSearching] = useState(false)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  // Guards against out-of-order responses: only the latest request may write.
  const requestSeqRef = useRef(0)

  const parsed = useMemo(() => parseSearchQuery(query), [query])
  const hasQuery = !isEmptySearchQuery(parsed)

  // Focus the input when the pane opens so Ctrl+F lands ready to type.
  useEffect(() => {
    if (!open) return
    setSelectedIndex(0)
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0)
    return () => window.clearTimeout(timer)
  }, [open])

  // Debounced search.
  useEffect(() => {
    if (!open) return
    if (!hasQuery) {
      requestSeqRef.current += 1
      setHits([])
      setIsSearching(false)
      return
    }

    const seq = ++requestSeqRef.current
    setIsSearching(true)
    const timer = window.setTimeout(() => {
      void searchMessages({ parsed, limit: RESULT_LIMIT, projectId, directOnly })
        .then((rows) => {
          if (seq !== requestSeqRef.current) return
          setHits(rows)
          setSelectedIndex(0)
        })
        .catch((error) => {
          if (seq !== requestSeqRef.current) return
          console.warn('[MessageSearchPanel] search failed', error)
          setHits([])
        })
        .finally(() => {
          if (seq === requestSeqRef.current) setIsSearching(false)
        })
    }, DEBOUNCE_MS)

    return () => window.clearTimeout(timer)
  }, [open, hasQuery, parsed, projectId, directOnly])

  // Keep the highlighted row visible while arrowing through results.
  useEffect(() => {
    if (!open) return
    const row = listRef.current?.querySelector<HTMLElement>(`[data-hit-index="${selectedIndex}"]`)
    row?.scrollIntoView({ block: 'nearest' })
  }, [open, selectedIndex])

  const handleSelect = useCallback(
    (hit: MessageSearchHit) => {
      // Picking a result is a navigation step, not a dismissal: the pane stays
      // open so the user can keep scanning after landing in a conversation.
      onSelectHit(hit)
    },
    [onSelectHit]
  )

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        if (hits.length === 0) return
        setSelectedIndex((index) => (index + 1) % hits.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        if (hits.length === 0) return
        setSelectedIndex((index) => (index - 1 + hits.length) % hits.length)
        return
      }
      if (event.key === 'Enter') {
        event.preventDefault()
        const hit = hits[selectedIndex]
        if (hit) handleSelect(hit)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    },
    [hits, selectedIndex, handleSelect, onClose]
  )

  if (!open) return null

  const roleChips: Array<{ role: SearchRole | null; label: string }> = [
    { role: null, label: t('search.filters.all') },
    { role: 'user', label: t('search.role.user') },
    { role: 'assistant', label: t('search.role.assistant') },
  ]

  return (
    <div
      role="region"
      aria-label={t('search.title')}
      className="flex h-full min-h-0 w-full flex-col bg-white dark:bg-card"
    >
      {showHeader && (
        <div className="border-subtle flex shrink-0 items-center justify-between border-b px-3 py-2">
          <span className="text-sm font-semibold text-secondary">{t('search.title')}</span>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="text-tertiary hover:bg-hover rounded-md p-1 transition-colors hover:text-secondary"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Search input */}
      <div className="border-subtle flex shrink-0 items-center gap-2 border-b px-3 py-2.5">
        <Search className="text-tertiary h-4 w-4 shrink-0" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t('search.placeholder')}
          aria-label={t('search.placeholder')}
          className="placeholder:text-tertiary min-w-0 flex-1 bg-transparent text-sm text-secondary outline-none"
        />
        {isSearching && <Loader2 className="text-tertiary h-4 w-4 shrink-0 animate-spin" />}
        {query && (
          <button
            type="button"
            aria-label={t('search.filters.clear')}
            className="text-tertiary shrink-0 rounded p-0.5 hover:text-secondary"
            onClick={() => setQuery('')}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Role chips — a view over the `from:` token, not separate state. */}
      <div className="border-subtle flex shrink-0 items-center gap-1.5 border-b px-3 py-2">
        {roleChips.map((chip) => {
          const active = parsed.role === chip.role
          return (
            <button
              key={chip.role ?? 'all'}
              type="button"
              onClick={() => setQuery(withRole(parsed, chip.role))}
              className={`rounded-full px-2.5 py-0.5 text-xs transition-colors ${
                active
                  ? 'bg-primary-100 text-primary-700 dark:bg-primary-100/20 dark:text-primary-300'
                  : 'text-tertiary hover:bg-hover hover:text-secondary'
              }`}
            >
              {chip.label}
            </button>
          )
        })}
      </div>

      {/* Results */}
      <div ref={listRef} className="custom-scrollbar min-h-0 flex-1 overflow-y-auto py-1">
        {!hasQuery && (
          <div className="text-tertiary px-3 py-10 text-center text-sm">{t('search.idle')}</div>
        )}
        {hasQuery && !isSearching && hits.length === 0 && (
          <div className="text-tertiary px-3 py-10 text-center text-sm">
            {t('search.noResults')}
          </div>
        )}
        {hits.map((hit, index) => {
          const isSelected = index === selectedIndex
          return (
            <button
              key={hit.messageId}
              type="button"
              data-hit-index={index}
              onClick={() => handleSelect(hit)}
              onMouseEnter={() => setSelectedIndex(index)}
              className={`flex w-full flex-col gap-1 px-3 py-2.5 text-left transition-colors ${
                isSelected ? 'bg-primary-50 dark:bg-primary-100/10' : 'hover:bg-hover'
              }`}
            >
              <div className="text-tertiary flex w-full items-center gap-1.5 text-[11px]">
                <MessageSquare className="h-3 w-3 shrink-0" />
                <span className="min-w-0 truncate font-medium text-secondary">
                  {hit.conversationTitle}
                </span>
                {hit.projectName && (
                  <>
                    <span className="shrink-0 opacity-60">·</span>
                    <span className="min-w-0 truncate">{hit.projectName}</span>
                  </>
                )}
                <span className="ml-auto shrink-0">{formatTimestamp(hit.timestamp)}</span>
              </div>
              <div className="line-clamp-2 text-sm text-secondary">
                {hit.snippet ? (
                  <>
                    <span>{hit.snippet.prefix}</span>
                    <mark className="rounded bg-amber-200/70 px-0.5 text-inherit dark:bg-amber-300/30">
                      {hit.snippet.match}
                    </mark>
                    <span>{hit.snippet.suffix}</span>
                  </>
                ) : (
                  <span className="text-tertiary italic">
                    {t(hit.role === 'user' ? 'search.role.user' : 'search.role.assistant')}
                  </span>
                )}
              </div>
            </button>
          )
        })}
      </div>

      {/* Footer hint */}
      <div className="border-subtle text-tertiary flex shrink-0 items-center gap-2 border-t px-3 py-2 text-[11px]">
        <span>{t('search.footer.navigate')}</span>
        <span>{t('search.footer.jump')}</span>
        <span>{t('search.footer.close')}</span>
        {hits.length > 0 && (
          <span className="ml-auto">
            {hits.length >= RESULT_LIMIT
              ? t('search.truncated', { count: RESULT_LIMIT })
              : t('search.resultCount', { count: hits.length })}
          </span>
        )}
      </div>
    </div>
  )
}
