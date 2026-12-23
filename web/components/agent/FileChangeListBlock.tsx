/**
 * Clickable file-change list — type badge + path per row, plus a
 * near-fullscreen diff viewer overlay on click.
 *
 * Shared by the two consent surfaces so they stay honest with each other:
 * `ToolAuthModal` (the unified authorization modal) and `QuestionCard` (in-flow
 * consent). A tool that moves its consent from one to the other must not lose
 * the ability to show the user WHICH files it is about to touch.
 */

import { useEffect, useState } from 'react'
import type { FileChange } from '@/opfs/types/opfs-types'
import { useT } from '@/i18n'

const FILE_LIST_LIMIT = 50

const FILE_TYPE_BADGE: Record<FileChange['type'], string> = {
  add: 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-400',
  modify: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-400',
  delete: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-400',
}

type FileDiffViewerModule = {
  FileDiffViewer: React.ComponentType<{
    fileChange: FileChange | null
    conversationId?: string | null
  }>
}

let fileDiffViewerPromise: Promise<FileDiffViewerModule | null> | null = null

function LazyFileDiffViewer({
  fileChange,
  conversationId,
}: {
  fileChange: FileChange | null
  conversationId: string | null
}) {
  const [Comp, setComp] = useState<FileDiffViewerModule['FileDiffViewer'] | null>(null)
  useEffect(() => {
    if (!fileDiffViewerPromise) {
      fileDiffViewerPromise = import('@/components/sync/FileDiffViewer')
        .then((m) => ({ FileDiffViewer: m.FileDiffViewer }) as FileDiffViewerModule)
        .catch(() => null)
    }
    let cancelled = false
    void fileDiffViewerPromise.then((m) => {
      // Wrap in an updater: passing a component function directly to setState makes
      // React treat it as an updater (basicStateReducer) and CALL it with the previous
      // state (null), crashing inside the component ("Cannot destructure 'fileChange'").
      if (!cancelled) setComp(() => m?.FileDiffViewer ?? null)
    })
    return () => {
      cancelled = true
    }
  }, [])
  if (!Comp) return null
  return <Comp fileChange={fileChange} conversationId={conversationId} />
}

export function FileChangeListBlock({
  changes,
  conversationId,
}: {
  changes: FileChange[]
  conversationId: string | null
}) {
  const t = useT()
  const [selected, setSelected] = useState<FileChange | null>(null)
  const shown = changes.slice(0, FILE_LIST_LIMIT)
  const overflow = changes.length - shown.length

  // Esc closes the diff viewer window. This is a read-only review overlay
  // (NOT the authorization modal — which must stay Esc-immune), so a
  // keyboard dismiss is safe. Capture phase so it wins over the modal's
  // own prevent-only Esc handler.
  useEffect(() => {
    if (!selected) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setSelected(null)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [selected])

  return (
    <div className="mt-3 rounded-lg border border-border bg-muted/30">
      <p className="border-b border-border px-3 py-1.5 text-xs font-medium text-muted-foreground">
        {t('agent.toolAuth.fileChangesTitle', { count: changes.length })}
        {' · '}
        {t('agent.toolAuth.clickToPreview')}
      </p>
      <ul className="max-h-48 overflow-y-auto py-1">
        {shown.map((c) => (
          <li key={c.path}>
            <button
              onClick={() => setSelected(c)}
              className="flex w-full items-center gap-2 px-3 py-1 text-left transition-colors hover:bg-muted"
            >
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                  FILE_TYPE_BADGE[c.type] ?? ''
                }`}
              >
                {c.type}
              </span>
              <span className="truncate font-mono text-xs text-foreground/80" title={c.path}>
                {c.path}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {overflow > 0 && (
        <p className="px-3 py-1.5 text-xs text-muted-foreground">
          {t('agent.toolAuth.moreFiles', { count: overflow })}
        </p>
      )}

      {/* Near-fullscreen diff viewer overlay (large review window). */}
      {selected && (
        <div
          className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setSelected(null)}
        >
          <div
            className="flex h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 border-b border-border px-4 py-3">
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                  FILE_TYPE_BADGE[selected.type] ?? ''
                }`}
              >
                {selected.type}
              </span>
              <span
                className="min-w-0 flex-1 truncate font-mono text-sm text-foreground"
                title={selected.path}
              >
                {selected.path}
              </span>
              <button
                onClick={() => setSelected(null)}
                className="shrink-0 rounded-lg border border-border px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-muted"
              >
                ✕
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-hidden">
              <LazyFileDiffViewer fileChange={selected} conversationId={conversationId} />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
