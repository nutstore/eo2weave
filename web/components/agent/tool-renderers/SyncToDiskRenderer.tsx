/**
 * Renderer for `sync-to-disk` — the one tool that commits pending OPFS changes
 * to the real disk.
 *
 * Why a dedicated renderer: this is the only irreversible step in the whole
 * workspace flow, and the generic fallback card answered it with raw JSON. What
 * a user wants to know after a flush is "which files hit the disk, and can I
 * undo it" — not what the arguments object looked like. The envelope already
 * carries that answer (`data.synced` / `skipped_conflicts` / `unsynced` /
 * `applied_deletions` / `snapshot_id`), so it is rendered as a plain file list.
 *
 * The list is built from the RESULT, not from a snapshot query: `synced` is
 * exactly what reached the disk, and resolving per-file sizes would mean an
 * async SQLite read inside a synchronous renderer. Paths are the answer; the
 * snapshot id underneath is the undo handle.
 *
 * File list semantics — every requested path ends in exactly one bucket, and
 * the buckets are rendered in the order that matters to a human:
 *   written   → reached the disk (green)
 *   conflicts → disk changed since baseline, skipped (amber)
 *   failed    → write attempted and errored (red)
 *   unsynced  → never attempted / still pending (grey)
 *   deletions → delete-type changes the user did not authorize (grey, with a
 *               reason: approving deletions is a separate explicit grant)
 */

import { useEffect, useState } from 'react'
import { HardDriveDownload, FileText, RotateCcw, AlertTriangle } from 'lucide-react'
import { useT } from '@/i18n'
import { getFSOverlayRepository } from '@/sqlite/repositories/fs-overlay.repository'
import { registerRenderer } from './registry'
import type { ToolRenderCtx } from './types'

// ── Envelope shape ──────────────────────────────────────────────────

interface SyncToDiskData {
  complete?: boolean
  failed_count?: number
  /** Paths that were attempted and errored. Absent on older envelopes. */
  failed?: unknown
  unsynced_count?: number
  unsynced?: unknown
  synced?: unknown
  synced_count?: number
  skipped_conflicts?: unknown
  excluded_deletions?: unknown
  applied_deletions?: unknown
  snapshot_id?: string
}

type FileStatus = 'written' | 'conflict' | 'failed' | 'unsynced' | 'blocked'

interface SyncFileRow {
  path: string
  status: FileStatus
}

/**
 * Above this many rows the list renders a slice plus a "show all" toggle.
 * A flush can legitimately touch hundreds of paths, and the card lives inline
 * in the conversation — mounting an unbounded list would stall rendering of
 * everything below it.
 */
const ROW_COLLAPSE_THRESHOLD = 20

// ── Extraction ──────────────────────────────────────────────────────

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

function extractData(ctx: ToolRenderCtx): SyncToDiskData | null {
  const data = ctx.result?.data
  return data && typeof data === 'object' ? (data as SyncToDiskData) : null
}

/**
 * Build the file rows. Ordering is deliberate: things that need attention
 * (conflict / failed / blocked) come BEFORE the successes, because a user who
 * expands this card is usually checking whether something did NOT go through.
 */
function extractRows(data: SyncToDiskData | null): SyncFileRow[] {
  if (!data) return []
  const rows: SyncFileRow[] = []
  const seen = new Set<string>()
  const push = (path: string, status: FileStatus) => {
    // A path can only be in one bucket; the first (most attention-worthy)
    // classification wins if the backend ever reports it twice.
    if (seen.has(path)) return
    seen.add(path)
    rows.push({ path, status })
  }

  for (const path of stringList(data.skipped_conflicts)) push(path, 'conflict')
  // Failed paths stay pending in the backend, so they also appear in
  // `unsynced`. Classify them first: "failed" is the true story, and pushing
  // them as "pending" would tell the user the write simply has not happened yet.
  for (const path of stringList(data.failed)) push(path, 'failed')
  for (const path of stringList(data.unsynced)) push(path, 'unsynced')
  for (const path of stringList(data.applied_deletions)) push(path, 'written')
  for (const path of stringList(data.synced)) push(path, 'written')

  // Deletions the user did not authorize are reported separately: they are not
  // failures (nothing went wrong), they are a permission boundary the agent hit.
  for (const path of stringList(data.excluded_deletions)) push(path, 'blocked')

  return rows
}

function extractSummary(ctx: ToolRenderCtx): string | undefined {
  const summary = ctx.args.summary
  return typeof summary === 'string' && summary.trim() ? summary.trim() : undefined
}

function extractError(ctx: ToolRenderCtx): string | undefined {
  const error = ctx.result?.error
  if (typeof error === 'string') return error
  if (error && typeof error === 'object') {
    const message = (error as Record<string, unknown>).message
    if (typeof message === 'string') return message
  }
  return undefined
}

// ── Presentation helpers ────────────────────────────────────────────

const STATUS_BADGE: Record<FileStatus, string> = {
  written: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-900/20 dark:text-emerald-400',
  conflict: 'bg-amber-50 text-amber-600 dark:bg-amber-900/20 dark:text-amber-400',
  failed: 'bg-red-50 text-red-600 dark:bg-red-900/20 dark:text-red-400',
  unsynced: 'bg-neutral-100 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400',
  blocked: 'bg-neutral-100 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400',
}

function statusKey(status: FileStatus): string {
  switch (status) {
    case 'written':
      return 'toolCallDisplay.syncToDisk.fileWritten'
    case 'conflict':
      return 'toolCallDisplay.syncToDisk.fileConflict'
    case 'failed':
      return 'toolCallDisplay.syncToDisk.fileFailed'
    case 'unsynced':
      return 'toolCallDisplay.syncToDisk.filePending'
    case 'blocked':
      return 'toolCallDisplay.syncToDisk.fileBlocked'
  }
}

/** Trim a long path from the left, matching how the other file renderers do it. */
function shortPath(path: string): string {
  const parts = path.split('/')
  return parts.length > 3 ? '…/' + parts.slice(-3).join('/') : path
}

// ── Register ────────────────────────────────────────────────────────

registerRenderer({
  name: 'sync-to-disk',
  icon: <HardDriveDownload className="h-3.5 w-3.5 text-neutral-400" />,

  Summary(ctx) {
    const t = useT()
    const data = extractData(ctx)
    const rows = extractRows(data)
    const summary = extractSummary(ctx)
    const written = rows.filter((r) => r.status === 'written').length
    const problems = rows.filter((r) => r.status === 'conflict' || r.status === 'failed').length

    // While the call is in flight there is no result yet — say what it is doing
    // rather than showing a zero count.
    if (ctx.isExecuting || ctx.isStreaming) {
      return (
        <>
          <code className="font-medium text-neutral-700 dark:text-foreground">sync-to-disk</code>
          <span className="truncate text-neutral-400 dark:text-neutral-500">
            {t('toolCallDisplay.executing')}
          </span>
        </>
      )
    }

    return (
      <>
        <code className="shrink-0 font-medium text-neutral-700 dark:text-foreground">
          sync-to-disk
        </code>
        {summary && (
          <span className="truncate text-neutral-400 dark:text-neutral-500" title={summary}>
            {summary}
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs">
          {problems > 0 && (
            <span className="flex items-center gap-0.5 text-amber-600 dark:text-amber-400">
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              {problems}
            </span>
          )}
          <span
            className={written > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-neutral-400'}
          >
            {t('toolCallDisplay.syncToDisk.fileCount', { count: written })}
          </span>
        </span>
      </>
    )
  },

  Detail(ctx) {
    const t = useT()
    // Rows are built lazily: this component renders for every sync-to-disk call
    // in the transcript, and a flush can touch hundreds of paths. Building the
    // row list only when the user actually expands the card keeps a long
    // conversation from paying that cost on every render.
    const [showAll, setShowAll] = useState(false)
    // The envelope carries the snapshot id from the moment of the flush, but
    // `pruneProjectSnapshots` can delete that row later. Showing an id whose
    // snapshot is gone would point the user at a record they cannot inspect.
    const [snapshotAlive, setSnapshotAlive] = useState<boolean | null>(null)

    // Hooks must run before any early return below. The lookup is cheap and only
    // fires when the envelope actually carries an id.
    const envelopeSnapshotId =
      typeof extractData(ctx)?.snapshot_id === 'string'
        ? (extractData(ctx)!.snapshot_id as string)
        : undefined
    useEffect(() => {
      if (!envelopeSnapshotId) return
      let cancelled = false
      getFSOverlayRepository()
        .snapshotExists(envelopeSnapshotId)
        .then((alive) => {
          if (!cancelled) setSnapshotAlive(alive)
        })
        .catch(() => {
          if (!cancelled) setSnapshotAlive(false)
        })
      return () => {
        cancelled = true
      }
    }, [envelopeSnapshotId])

    if (ctx.isError) {
      const message = extractError(ctx)
      return (
        <div className="px-3 py-2">
          <div className="rounded-md border border-red-100 bg-red-50 p-2 text-xs text-red-600 dark:border-red-900/30 dark:bg-red-900/20 dark:text-red-400">
            {message ?? 'sync-to-disk failed'}
          </div>
        </div>
      )
    }

    if (ctx.isExecuting || ctx.isStreaming) {
      return (
        <div className="space-y-1.5 px-3 py-2">
          {[60, 45, 70].map((w, i) => (
            <div
              key={i}
              className="h-3 animate-pulse rounded bg-neutral-100 dark:bg-neutral-800"
              style={{ width: `${w}%` }}
            />
          ))}
        </div>
      )
    }

    const data = extractData(ctx)
    const rows = extractRows(data)
    const snapshotId = typeof data?.snapshot_id === 'string' ? data.snapshot_id : undefined

    if (rows.length === 0) {
      return (
        <div className="px-3 py-2 text-xs text-neutral-400 dark:text-neutral-500">
          {t('toolCallDisplay.syncToDisk.noFiles')}
        </div>
      )
    }

    const visibleRows =
      rows.length > ROW_COLLAPSE_THRESHOLD && !showAll
        ? rows.slice(0, ROW_COLLAPSE_THRESHOLD)
        : rows
    const hiddenCount = rows.length - visibleRows.length

    return (
      <div className="space-y-2 px-3 py-2">
        {/* No summary line here: the collapsed row above already shows the
            agent's note, and repeating it inside the expanded body was pure
            noise. The expanded state is only about the file list. */}

        {/* One row per path. Attention-worthy statuses sort first (see extractRows). */}
        <ul className="overflow-hidden rounded-md border border-neutral-200 dark:border-neutral-700">
          {visibleRows.map((row) => (
            <li
              key={`${row.status}:${row.path}`}
              className="flex items-center gap-2 border-b border-neutral-100 px-2 py-1.5 last:border-b-0 dark:border-neutral-800"
            >
              <FileText className="h-3 w-3 shrink-0 text-neutral-400" aria-hidden="true" />
              <span
                className="min-w-0 flex-1 truncate font-mono text-[11px] text-neutral-600 dark:text-neutral-300"
                title={row.path}
              >
                {shortPath(row.path)}
              </span>
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-medium ${STATUS_BADGE[row.status]}`}
              >
                {t(statusKey(row.status))}
              </span>
            </li>
          ))}
        </ul>

        {hiddenCount > 0 && (
          <button
            type="button"
            className="text-[11px] font-medium text-primary-600 transition-colors hover:underline dark:text-primary-400"
            onClick={() => setShowAll(true)}
          >
            {t('toolCallDisplay.syncToDisk.showAllFiles', { count: hiddenCount })}
          </button>
        )}

        {/* Snapshot reference. Labelled "reversible" because `snapshot_restore`
            now supports `reverse: true`, which undoes the flush using the
            captured before-content — without that flag it would merely replay
            the same bytes, so the label depends on the capability existing. */}
        {snapshotId && snapshotAlive === true && (
          <div className="flex items-center gap-1 text-[10px] text-neutral-400 dark:text-neutral-500">
            <RotateCcw className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
            <span className="font-mono">{snapshotId}</span>
            <span aria-hidden="true">·</span>
            <span>{t('toolCallDisplay.syncToDisk.reversible')}</span>
          </div>
        )}
      </div>
    )
  },
})
