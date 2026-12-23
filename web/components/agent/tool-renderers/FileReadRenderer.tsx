/**
 * Renderer for `read` tool — file content preview with line numbers.
 */

import { FileText } from 'lucide-react'
import { CopyIconButton } from '../CopyIconButton'
import { StreamingSkeleton } from './StreamingSkeleton'
import { registerRenderer } from './registry'
import type { ToolRenderCtx } from './types'
import { useT } from '@/i18n'
import { shortPath } from '@/lib/utils'

registerRenderer({
  name: 'read',
  icon: <FileText className="h-3.5 w-3.5 text-neutral-400" />,
  Summary(ctx) {
    const t = useT()
    const path = extractPath(ctx.args)
    const content = extractContent(ctx)
    const lineCount = content ? content.split('\n').length : 0

    return (
      <>
        <code className="font-medium text-neutral-700 dark:text-foreground">read</code>
        {path && (
          <span className="truncate text-neutral-400 text-neutral-500 dark:text-neutral-500">
            {shortPath(path)}
          </span>
        )}
        {ctx.isExecuting ? (
          <span className="ml-auto shrink-0 text-xs text-blue-500">
            {t('agent.toolStatus.reading')}
          </span>
        ) : ctx.isError ? null : (
          <span className="ml-auto shrink-0 text-xs text-neutral-400">{lineCount} lines</span>
        )}
      </>
    )
  },
  Detail(ctx) {
    const content = extractContent(ctx)
    const path = extractPath(ctx.args)

    if (ctx.isError) {
      return <ErrorDetail ctx={ctx} />
    }

    if (!content) {
      if (ctx.isExecuting)
        return <StreamingSkeleton widths={[48, 60, 40, 55, 35]} gap="space-y-1.5" header />
      return <NoResultDetail ctx={ctx} />
    }

    const lines = content.split('\n')
    const maxPreview = 50
    const headCount = 20
    const tailCount = 5
    const truncated = lines.length > maxPreview
    const head = truncated ? lines.slice(0, headCount) : lines
    const tail = truncated ? lines.slice(-tailCount) : []
    const hidden = lines.length - headCount - tailCount
    const lnWidth = String(lines.length).length

    return (
      <div className="space-y-2 px-3 py-2">
        {path && (
          <div className="font-mono text-xs text-neutral-400 text-neutral-500 dark:text-neutral-500">
            {path}
          </div>
        )}
        <div className="overflow-x-auto rounded-md border border-neutral-100 bg-white dark:border-neutral-800 dark:bg-neutral-900">
          <pre className="p-2 font-mono text-xs leading-5 text-neutral-400 text-neutral-600 dark:text-neutral-400">
            {head.map((line, i) => (
              <Line key={i} num={i + 1} width={lnWidth}>
                {line}
              </Line>
            ))}
            {truncated && (
              <div className="select-none py-0.5 text-neutral-300 text-neutral-700 dark:text-neutral-700">
                {' '.repeat(lnWidth + 1)}... {hidden} lines hidden
              </div>
            )}
            {truncated &&
              tail.map((line, i) => (
                <Line key={headCount + hidden + i} num={headCount + hidden + i + 1} width={lnWidth}>
                  {line}
                </Line>
              ))}
          </pre>
        </div>
        <div className="flex justify-end">
          <CopyIconButton content={content} />
        </div>
      </div>
    )
  },
})

function Line({ num, width, children }: { num: number; width: number; children: string }) {
  return (
    <div>
      <span
        className="select-none text-neutral-300 text-neutral-700 dark:text-neutral-700"
        style={{
          minWidth: width + 'ch',
          display: 'inline-block',
          textAlign: 'right',
          marginRight: '12px',
        }}
      >
        {num}
      </span>
      {children}
    </div>
  )
}

function extractPath(args: Record<string, unknown>): string | undefined {
  return typeof args.path === 'string' ? args.path : undefined
}

function extractContent(ctx: ToolRenderCtx): string | undefined {
  const data = ctx.result?.data as Record<string, unknown> | undefined
  if (data && typeof data.content === 'string') return data.content
  return undefined
}

function ErrorDetail({ ctx }: { ctx: ToolRenderCtx }) {
  const errMsg = extractErrorMessage(ctx.result?.error)
  return (
    <div className="px-3 py-2">
      <div className="rounded-md border border-red-100 bg-red-50 p-2 text-xs text-red-600 dark:border-red-900/30 dark:bg-red-900/20 dark:text-red-400">
        {errMsg}
      </div>
    </div>
  )
}

/** Extract a human-readable error message from V2 envelope error (object) or legacy string. */
function extractErrorMessage(error: unknown): string {
  if (typeof error === 'string') return error
  if (
    error &&
    typeof error === 'object' &&
    typeof (error as Record<string, unknown>).message === 'string'
  ) {
    return (error as Record<string, unknown>).message as string
  }
  return 'Error'
}

function NoResultDetail({ ctx }: { ctx: ToolRenderCtx }) {
  return (
    <div className="px-3 py-2">
      <div className="text-xs text-neutral-400 text-neutral-500 dark:text-neutral-500">
        No content returned
      </div>
      <RawJsonFallback args={ctx.args} rawResult={ctx.rawResult} />
    </div>
  )
}

function RawJsonFallback({
  args,
  rawResult,
}: {
  args: Record<string, unknown>
  rawResult?: string
}) {
  return (
    <div className="mt-2 space-y-2">
      <div>
        <div className="mb-1 text-[10px] text-neutral-400">Arguments</div>
        <pre className="max-h-32 overflow-auto rounded bg-neutral-50 p-2 text-[11px] text-neutral-400 text-neutral-500 dark:bg-neutral-900 dark:text-neutral-400">
          {JSON.stringify(args, null, 2)}
        </pre>
      </div>
      {rawResult && (
        <div>
          <div className="mb-1 text-[10px] text-neutral-400">Result</div>
          <pre className="max-h-32 overflow-auto rounded bg-neutral-50 p-2 text-[11px] text-neutral-400 text-neutral-500 dark:bg-neutral-900 dark:text-neutral-400">
            {rawResult}
          </pre>
        </div>
      )}
    </div>
  )
}
