/**
 * Renderer for `ls` tool — directory listing with file/folder icons.
 */

import { Folder } from 'lucide-react'
import { StreamingSkeleton } from './StreamingSkeleton'
import { registerRenderer } from './registry'
import type { ToolRenderCtx } from './types'

interface LsEntry {
  name: string
  path?: string
  kind?: string
  type?: string
  size?: number
  [key: string]: unknown
}

registerRenderer({
  name: 'ls',
  icon: <Folder className="h-3.5 w-3.5 text-neutral-400" />,
  Summary(ctx) {
    const dirPath = typeof ctx.args.path === 'string' ? ctx.args.path : undefined
    const entries = extractEntries(ctx)
    const fileCount = entries.filter((e) => isFile(e)).length
    const dirCount = entries.filter((e) => isDir(e)).length

    // Show error message in summary when tool failed
    const errMsg = ctx.isError ? getErrorMessage(ctx) : undefined

    return (
      <>
        <code className="font-medium text-neutral-700 dark:text-foreground">ls</code>
        {dirPath && (
          <span className="truncate text-neutral-400 text-neutral-500 dark:text-neutral-500">
            {dirPath}
          </span>
        )}
        {errMsg && !ctx.isExecuting && !ctx.isStreaming && (
          <span className="ml-auto max-w-[60%] shrink-0 truncate text-xs text-red-400 dark:text-red-400/80">
            {errMsg}
          </span>
        )}
        {!ctx.isExecuting && !ctx.isStreaming && !errMsg && (
          <span className="ml-auto shrink-0 text-xs text-neutral-400">
            {fileCount + dirCount} item{fileCount + dirCount !== 1 ? 's' : ''}
          </span>
        )}
      </>
    )
  },
  Detail(ctx) {
    const entries = extractEntries(ctx)
    const dirPath = typeof ctx.args.path === 'string' ? ctx.args.path : undefined
    const pattern = typeof ctx.args.pattern === 'string' ? ctx.args.pattern : undefined

    if (entries.length === 0) {
      if (ctx.isExecuting)
        return (
          <StreamingSkeleton
            widths={[70, 55, 80, 45, 60]}
            gap="space-y-1.5"
            icons
            iconSize="h-3.5 w-3.5"
          />
        )
      // Check for error response (e.g. directory_not_found)
      const errMsg = getErrorMessage(ctx)
      if (errMsg) {
        return <div className="px-3 py-2 text-xs text-red-400 dark:text-red-400/80">{errMsg}</div>
      }
      return (
        <div className="px-3 py-2 text-xs text-neutral-400 text-neutral-500 dark:text-neutral-500">
          {dirPath ? `${dirPath} is empty` : 'No entries'}
        </div>
      )
    }

    const dirs = entries.filter((e) => isDir(e))
    const files = entries.filter((e) => isFile(e))
    const maxShow = 15

    return (
      <div className="space-y-1.5 px-3 py-2">
        {pattern && (
          <div className="mb-1 text-[10px] text-neutral-400">
            filter:{' '}
            <span className="rounded bg-neutral-100 px-1.5 py-0.5 dark:bg-neutral-800">
              {pattern}
            </span>
          </div>
        )}

        {dirPath && (
          <div className="mb-1 font-mono text-xs text-neutral-400 text-neutral-500 dark:text-neutral-500">
            {dirPath}
          </div>
        )}

        {/* Directories first */}
        {dirs.slice(0, maxShow).map((entry, i) => (
          <div
            key={`d-${i}`}
            className="flex items-center gap-2 text-xs"
            style={{ animation: `tool-row-in .2s ease-out ${i * 20}ms backwards` }}
          >
            <FolderIcon />
            <span
              className="truncate font-medium text-neutral-300 text-neutral-600 dark:text-neutral-300"
              title={entry.path || entry.name}
            >
              {entry.path || entry.name}/
            </span>
          </div>
        ))}

        {/* Files */}
        {files.slice(0, maxShow - dirs.length).map((entry, i) => (
          <div
            key={`f-${i}`}
            className="flex items-center gap-2 text-xs"
            style={{ animation: `tool-row-in .2s ease-out ${(dirs.length + i) * 20}ms backwards` }}
          >
            <FileIcon name={entry.name} />
            <span
              className="truncate text-neutral-400 text-neutral-500 dark:text-neutral-400"
              title={entry.path || entry.name}
            >
              {entry.path || entry.name}
            </span>
          </div>
        ))}

        {dirs.length + files.length > maxShow && (
          <div className="text-[10px] text-neutral-400 text-neutral-600 dark:text-neutral-600">
            +{dirs.length + files.length - maxShow} more items
          </div>
        )}
      </div>
    )
  },
})

/** Extract a human-readable error message from the tool result envelope. */
function getErrorMessage(ctx: ToolRenderCtx): string | undefined {
  if (!ctx.isError) return undefined
  const result = ctx.result as Record<string, unknown> | null
  if (result?.error && typeof result.error === 'object') {
    const err = result.error as Record<string, unknown>
    return typeof err.message === 'string' ? err.message : undefined
  }
  return undefined
}

function extractEntries(ctx: ToolRenderCtx): LsEntry[] {
  const data = ctx.result?.data
  if (Array.isArray(data)) return data as LsEntry[]

  // Fallback: parse text output from ls tool
  // list mode: indented tree like "  dir/\n    file.ts"
  // glob mode: plain paths like "src/dir/file.ts"
  const text =
    typeof ctx.result?.data === 'string'
      ? ctx.result.data
      : typeof ctx.rawResult === 'string'
        ? (() => {
            try {
              const parsed = JSON.parse(ctx.rawResult!) as Record<string, unknown>
              if (typeof parsed.data === 'string') return parsed.data
            } catch {
              /* not JSON */
            }
            // Might be plain text (not JSON envelope)
            if (!ctx.rawResult!.startsWith('{')) return ctx.rawResult!
            return undefined
          })()
        : undefined

  if (!text) return []

  const entries: LsEntry[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('...') || trimmed.startsWith('No ')) continue
    const name = trimmed.replace(/\s*\([\d.]+[BKMG]?\)\s*$/, '') // strip size suffix
    const isDir = name.endsWith('/')
    entries.push({
      name: isDir ? name.slice(0, -1) : name,
      kind: isDir ? 'directory' : 'file',
      type: isDir ? 'directory' : 'file',
    })
  }
  return entries
}

function isFile(e: LsEntry): boolean {
  return e.kind === 'file' || e.type === 'file'
}

function isDir(e: LsEntry): boolean {
  return e.kind === 'directory' || e.type === 'directory'
}

function FolderIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      className="shrink-0 text-blue-400"
    >
      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
    </svg>
  )
}

function FileIcon({ name }: { name: string }) {
  const ext = name.split('.').pop()?.toLowerCase()
  const color =
    ext === 'tsx' || ext === 'ts'
      ? 'text-blue-400'
      : ext === 'jsx' || ext === 'js'
        ? 'text-yellow-500'
        : ext === 'css' || ext === 'scss'
          ? 'text-pink-400'
          : ext === 'json'
            ? 'text-green-500'
            : ext === 'md'
              ? 'text-neutral-400'
              : ext === 'py'
                ? 'text-emerald-400'
                : 'text-neutral-400'

  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      className={`${color} shrink-0`}
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
    </svg>
  )
}
