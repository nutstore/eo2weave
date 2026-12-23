/**
 * Renderer for `edit` tool — unified diff view.
 * Supports both legacy {old_text, new_text} and current {edits: [{old_text, new_text}]} formats.
 * For multi-edit, each edit entry is rendered as a separate diff block.
 */

import { CircleAlert, Pencil } from 'lucide-react'
import { useT } from '@/i18n'
import { shortPath } from '@/lib/utils'
import { CopyIconButton } from '../CopyIconButton'
import { registerRenderer } from './registry'
import type { ToolRenderCtx } from './types'

/** A single edit entry parsed from args */
interface EditEntry {
  oldText: string
  newText: string
}

/** Parse edit entries from args — supports both legacy and current formats */
function parseEditEntries(args: Record<string, unknown>): EditEntry[] {
  // Legacy format: top-level old_text / new_text
  if (typeof args.old_text === 'string' || typeof args.new_text === 'string') {
    return [
      {
        oldText: typeof args.old_text === 'string' ? args.old_text : '',
        newText: typeof args.new_text === 'string' ? args.new_text : '',
      },
    ]
  }

  // Current format: edits array
  const edits = args.edits
  if (Array.isArray(edits) && edits.length > 0) {
    const entries: EditEntry[] = []
    for (const e of edits) {
      if (e && typeof e === 'object') {
        entries.push({
          oldText: typeof e.old_text === 'string' ? e.old_text : '',
          newText: typeof e.new_text === 'string' ? e.new_text : '',
        })
      }
    }
    if (entries.length > 0) return entries
  }

  return []
}

registerRenderer({
  name: 'edit',
  icon: <Pencil className="h-3.5 w-3.5 text-neutral-400" />,
  Summary(ctx) {
    const path = typeof ctx.args.path === 'string' ? ctx.args.path : undefined
    const entries = parseEditEntries(ctx.args)

    // Aggregate del/add counts across all edit entries
    let delCount = 0
    let addCount = 0
    for (const entry of entries) {
      const diff = computeDiff(entry.oldText, entry.newText)
      delCount += diff.filter((d) => d.type === 'del').length
      addCount += diff.filter((d) => d.type === 'add').length
    }
    const hasChanges = delCount > 0 || addCount > 0

    return (
      <>
        <code className="font-medium text-neutral-700 dark:text-foreground">edit</code>
        {path && (
          <span className="truncate text-neutral-400 text-neutral-500 dark:text-neutral-500">
            {shortPath(path)}
          </span>
        )}
        {ctx.isStreaming && hasChanges && (
          <span className="ml-auto flex shrink-0 items-center gap-1">
            {delCount > 0 && (
              <span className="text-xs text-red-400 dark:text-red-500">-{delCount}</span>
            )}
            {addCount > 0 && (
              <span className="text-xs text-green-500 dark:text-green-400">+{addCount}</span>
            )}
            <span className="text-xs text-neutral-400">…</span>
          </span>
        )}
        {!ctx.isStreaming && !ctx.isExecuting && (
          <span className="ml-auto flex shrink-0 items-center gap-1">
            {delCount > 0 && (
              <span className="text-xs text-red-400 dark:text-red-500">-{delCount}</span>
            )}
            {addCount > 0 && (
              <span className="text-xs text-green-500 dark:text-green-400">+{addCount}</span>
            )}
            {!hasChanges && <span className="text-xs text-neutral-400">no change</span>}
          </span>
        )}
      </>
    )
  },
  Detail(ctx) {
    // Call the hook BEFORE any early return. It used to sit after the
    // `ctx.isError` branch, so an error result rendered fewer hooks than a
    // successful one — React's "rendered fewer hooks than expected" crash when
    // the same card switched between the two.
    const t = useT()
    if (ctx.isError) {
      return <ErrorDetail ctx={ctx} />
    }

    const path = typeof ctx.args.path === 'string' ? ctx.args.path : undefined
    const entries = parseEditEntries(ctx.args)
    const replaceAll = ctx.args.replace_all === true
    const skippedEdits = parseFailedEdits(ctx)
    const skippedIndexes = new Set(skippedEdits.map((f) => f.editIndex))

    if (entries.length === 0) {
      if (ctx.isExecuting || ctx.isStreaming) return <StreamingPlaceholder />
      return <div className="px-3 py-2 text-xs text-neutral-400">No content</div>
    }

    const skippedBanner = skippedEdits.length > 0 && (
      <div className="space-y-1">
        {skippedEdits.map((f) => (
          <div
            key={f.editIndex}
            className="flex items-start gap-1.5 rounded-md border border-amber-100 bg-amber-50 px-2 py-1 dark:border-amber-900/30 dark:bg-amber-900/20"
          >
            <CircleAlert className="mt-0.5 h-3 w-3 shrink-0 text-amber-500" />
            <div className="min-w-0 text-[11px] leading-4 text-amber-600 dark:text-amber-400/90">
              <span className="font-medium">
                {t('toolCallDisplay.editSkippedLabel', { index: f.editIndex + 1 })}
              </span>
              <span className="text-amber-500/80 dark:text-amber-400/70"> — {f.reason}</span>
            </div>
          </div>
        ))}
      </div>
    )

    // For single edit, render as before (no separator needed)
    if (entries.length === 1) {
      const entry = entries[0]!
      if (!entry.oldText && !entry.newText) {
        if (ctx.isExecuting || ctx.isStreaming) return <StreamingPlaceholder />
        return <div className="px-3 py-2 text-xs text-neutral-400">No content</div>
      }
      return (
        <div className="space-y-2 px-3 py-2">
          {path && <PathHeader path={path} replaceAll={replaceAll} />}
          {skippedBanner}
          <DiffBlock diff={computeDiff(entry.oldText, entry.newText)} />
          {ctx.isStreaming && <StreamingIndicator />}
          <div className="flex justify-end">
            <CopyIconButton content={entry.newText} />
          </div>
        </div>
      )
    }

    // For multiple edits, render each as a separate diff block with a header
    const allNewText = entries.map((e) => e.newText).join('\n')
    return (
      <div className="space-y-2 px-3 py-2">
        {path && <PathHeader path={path} replaceAll={replaceAll} />}
        {skippedBanner}
        {entries.map((entry, i) => {
          const diff = computeDiff(entry.oldText, entry.newText)
          const hasChanges = diff.some((d) => d.type === 'add' || d.type === 'del')
          const isSkipped = skippedIndexes.has(i)
          return (
            <div key={i} className={isSkipped ? 'opacity-60' : undefined}>
              {entries.length > 1 && (
                <div className="mb-1 flex items-center gap-2">
                  <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-[10px] font-medium text-neutral-400 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-500">
                    Edit {i + 1} of {entries.length}
                  </span>
                  {isSkipped && (
                    <span className="flex items-center gap-0.5 rounded border border-amber-100 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:border-amber-900/30 dark:bg-amber-900/20 dark:text-amber-400/90">
                      <CircleAlert className="h-3 w-3 shrink-0 text-amber-500" />
                      {t('toolCallDisplay.editSkippedBadge')}
                    </span>
                  )}
                  {!isSkipped && !hasChanges && (
                    <span className="text-[10px] text-neutral-400">no change</span>
                  )}
                  {!isSkipped && hasChanges && (
                    <span className="flex items-center gap-1">
                      {diff.filter((d) => d.type === 'del').length > 0 && (
                        <span className="text-[10px] text-red-400 dark:text-red-500">
                          -{diff.filter((d) => d.type === 'del').length}
                        </span>
                      )}
                      {diff.filter((d) => d.type === 'add').length > 0 && (
                        <span className="text-[10px] text-green-500 dark:text-green-400">
                          +{diff.filter((d) => d.type === 'add').length}
                        </span>
                      )}
                    </span>
                  )}
                </div>
              )}
              <DiffBlock diff={diff} />
            </div>
          )
        })}
        {ctx.isStreaming && <StreamingIndicator />}
        <div className="flex justify-end">
          <CopyIconButton content={allNewText} />
        </div>
      </div>
    )
  },
})

// ── Sub-components ──────────────────────────────────────────────────

/** Parsed error info for the edit tool */
interface EditErrorInfo {
  message: string
  /** Failing edit entry index from `edits[i]` in the error message, when present */
  editIndex: number | null
}

/** Parse failedEdits from the success payload — entries skipped during partial apply */
function parseFailedEdits(
  ctx: ToolRenderCtx
): Array<{ editIndex: number; code: string; reason: string }> {
  const data = ctx.result?.data
  if (!data || typeof data !== 'object') return []
  const failed = (data as Record<string, unknown>).failedEdits
  if (!Array.isArray(failed)) return []
  return failed.filter(
    (f): f is { editIndex: number; code: string; reason: string } =>
      f !== null &&
      typeof f === 'object' &&
      typeof (f as Record<string, unknown>).editIndex === 'number'
  )
}

function parseEditError(ctx: ToolRenderCtx): EditErrorInfo {
  const message = extractError(ctx)
  const rawCode = ctx.result?.error
  const code =
    rawCode && typeof rawCode === 'object' ? (rawCode as Record<string, unknown>).code : undefined

  // Match failure errors identify the offending entry as edits[i]
  const isMatchError =
    code === 'old_text_not_found' || code === 'ambiguous_match' || code === 'overlapping_edits'
  if (isMatchError && typeof message === 'string') {
    const m = message.match(/edits\[(\d+)\]/)
    if (m) return { message, editIndex: Number(m[1]) }
  }
  return { message, editIndex: null }
}

/** Rich failure rendering — shows exactly which replacement text could not be applied */
function ErrorDetail({ ctx }: { ctx: ToolRenderCtx }) {
  const err = parseEditError(ctx)
  const entries = parseEditEntries(ctx.args)
  const failedEntry = err.editIndex !== null ? entries[err.editIndex] : undefined
  const othersFailed = err.editIndex === null || !failedEntry

  const codeRaw = ctx.result?.error
  const code =
    codeRaw && typeof codeRaw === 'object'
      ? String((codeRaw as Record<string, unknown>).code ?? '')
      : ''
  const labelByCode: Record<string, string> = {
    old_text_not_found: '未找到匹配文本',
    ambiguous_match: '匹配到多处，无法确定替换位置',
    overlapping_edits: '编辑区域重叠',
    stale_snapshot: '文件在读取后已被修改',
    read_required: '需要先读取文件',
  }
  const title = labelByCode[code] ?? '编辑失败'

  return (
    <div className="space-y-2 px-3 py-2">
      <div className="flex items-start gap-2 rounded-md border border-red-100 bg-red-50 p-2 dark:border-red-900/30 dark:bg-red-900/20">
        <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-500" />
        <div className="min-w-0 space-y-1">
          <div className="text-xs font-medium text-red-600 dark:text-red-400">{title}</div>
          <div className="whitespace-pre-wrap break-words text-[11px] leading-4 text-red-500/80 dark:text-red-400/70">
            {err.message}
          </div>
        </div>
      </div>

      {!othersFailed && (
        <div className="space-y-1">
          <div className="text-[11px] text-neutral-500 dark:text-neutral-400">
            无法替换的第 {err.editIndex! + 1} 条内容：
          </div>
          <UnmatchedBlock text={failedEntry.oldText} variant={code} />
        </div>
      )}
    </div>
  )
}

/** Highlight the text that failed to match with line-level markers */
function UnmatchedBlock({ text, variant }: { text: string; variant: string }) {
  if (!text) return null
  const lines = text.split('\n')
  return (
    <div className="overflow-hidden rounded-md border border-red-200 bg-white dark:border-red-900/40 dark:bg-neutral-900">
      <div className="p-2 font-mono text-xs leading-5">
        {lines.map((line, i) => (
          <div key={i} className="bg-red-50 text-red-700 dark:bg-red-900/10 dark:text-red-400">
            <span className="mr-1 select-none opacity-60">
              {variant === 'ambiguous_match' ? '~' : '-'}
            </span>
            <span className="whitespace-pre-wrap break-all">{line || '\u00A0'}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function PathHeader({ path, replaceAll }: { path: string; replaceAll: boolean }) {
  return (
    <div className="flex items-center gap-2 text-xs text-neutral-400 text-neutral-500 dark:text-neutral-500">
      <span className="font-mono">{path}</span>
      {replaceAll && (
        <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-[10px] dark:bg-neutral-800">
          replace all
        </span>
      )}
    </div>
  )
}

function DiffBlock({ diff }: { diff: DiffLine[] }) {
  if (diff.length === 0) return null
  return (
    <div className="overflow-hidden rounded-md border border-neutral-100 bg-white dark:border-neutral-800 dark:bg-neutral-900">
      <div className="p-2 font-mono text-xs leading-5">
        {diff.map((d, i) => (
          <div
            key={i}
            className={
              d.type === 'add'
                ? 'bg-green-50 text-green-700 dark:bg-green-900/10 dark:text-green-400'
                : d.type === 'del'
                  ? 'bg-red-50 text-red-700 dark:bg-red-900/10 dark:text-red-400'
                  : 'text-neutral-400 text-neutral-500 dark:text-neutral-500'
            }
          >
            <span className="mr-1 select-none">
              {d.type === 'add' ? '+' : d.type === 'del' ? '-' : ' '}
            </span>
            <span className="whitespace-pre-wrap break-all">{d.text || '\u00A0'}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function StreamingIndicator() {
  return (
    <div className="flex items-center gap-1.5 border-t border-neutral-100 px-2 py-1.5 dark:border-neutral-800">
      <span className="inline-block h-2 w-0.5 animate-pulse bg-blue-500" />
      <span className="text-[11px] text-neutral-400">编辑中…</span>
    </div>
  )
}

// ── Diff utilities ──────────────────────────────────────────────────

interface DiffLine {
  type: 'ctx' | 'add' | 'del'
  text: string
}

function computeDiff(oldText: string, newText: string): DiffLine[] {
  if (!oldText && !newText) return []

  const oldLines = oldText.split('\n')
  const newLines = newText.split('\n')
  const result: DiffLine[] = []

  // Find common prefix length
  let prefixEnd = 0
  while (
    prefixEnd < oldLines.length &&
    prefixEnd < newLines.length &&
    oldLines[prefixEnd] === newLines[prefixEnd]
  ) {
    prefixEnd++
  }

  // Find common suffix length (don't overlap with prefix)
  let suffixLen = 0
  while (
    suffixLen < oldLines.length - prefixEnd &&
    suffixLen < newLines.length - prefixEnd &&
    oldLines[oldLines.length - 1 - suffixLen] === newLines[newLines.length - 1 - suffixLen]
  ) {
    suffixLen++
  }

  // Context prefix — up to 2 lines
  const ctxPrefixStart = Math.max(0, prefixEnd - 2)
  for (let i = ctxPrefixStart; i < prefixEnd; i++) {
    result.push({ type: 'ctx', text: oldLines[i] })
  }

  // Removed lines
  const delEnd = oldLines.length - suffixLen
  for (let i = prefixEnd; i < delEnd; i++) {
    result.push({ type: 'del', text: oldLines[i] })
  }

  // Added lines
  const addEnd = newLines.length - suffixLen
  for (let i = prefixEnd; i < addEnd; i++) {
    result.push({ type: 'add', text: newLines[i] })
  }

  // Context suffix — up to 2 lines
  const ctxSuffixEnd = Math.min(newLines.length, newLines.length - suffixLen + 2)
  for (let i = newLines.length - suffixLen; i < ctxSuffixEnd; i++) {
    result.push({ type: 'ctx', text: newLines[i] })
  }

  return result
}

function extractError(ctx: ToolRenderCtx): string {
  const raw = ctx.result?.error
  // V2 envelope: error is { code, message, retryable }
  if (
    raw &&
    typeof raw === 'object' &&
    typeof (raw as Record<string, unknown>).message === 'string'
  ) {
    return (raw as Record<string, unknown>).message as string
  }
  // Legacy: error is a plain string
  if (typeof raw === 'string') return raw
  return 'Edit failed'
}

function StreamingPlaceholder() {
  return (
    <div className="px-3 py-2">
      <div className="space-y-1">
        <div className="h-3 w-3/4 rounded bg-red-50 dark:bg-red-900/10" />
        <div className="h-3 w-1/2 rounded bg-red-50 dark:bg-red-900/10" />
        <div className="h-3 w-2/3 rounded bg-green-50 dark:bg-green-900/10" />
        <div className="h-3 w-1/3 rounded bg-green-50 dark:bg-green-900/10" />
      </div>
    </div>
  )
}
