/**
 * Renderer for `write` tool — file creation/overwrite with content preview.
 * Supports inline line comments (git-diff review style):
 *   - Click a line number to select it (single line)
 *   - Shift+Click another line number to extend selection (multi-line range)
 *   - Composer appears at the bottom to write a comment for the selected range
 *   - Multiple comments can be added, shown as tags at the bottom
 *   - "Send all comments" submits everything as one message to the AI
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  FilePlus,
  ChevronDown,
  MessageSquarePlus,
  X,
  Send,
  MessageSquare,
  Maximize2,
  Minimize2,
} from 'lucide-react'
import { CopyIconButton } from '../CopyIconButton'
import { StreamingSkeleton } from './StreamingSkeleton'
import { useConversationActions } from '../ConversationActionContext'
import { registerRenderer } from './registry'
import { shortPath } from '@/lib/utils'
import type { ToolRenderCtx } from './types'

registerRenderer({
  name: 'write',
  icon: <FilePlus className="h-3.5 w-3.5 text-neutral-400" />,
  Summary(ctx) {
    const path = typeof ctx.args.path === 'string' ? ctx.args.path : undefined
    const content = typeof ctx.args.content === 'string' ? ctx.args.content : undefined
    const action = extractAction(ctx)
    const lineCount = content ? content.split('\n').length : 0

    return (
      <>
        <code className="font-medium text-neutral-700 dark:text-foreground">write</code>
        {path && (
          <span className="truncate text-neutral-400 text-neutral-500 dark:text-neutral-500">
            {shortPath(path)}
          </span>
        )}
        {!ctx.isStreaming && !ctx.isExecuting && (
          <span className="ml-auto flex shrink-0 items-center gap-1 text-xs text-neutral-400">
            {action ?? 'written'}
            {lineCount > 0 && <span>{lineCount} lines</span>}
          </span>
        )}
        {ctx.isStreaming && lineCount > 0 && (
          <span className="ml-auto shrink-0 text-xs text-neutral-400">{lineCount} lines…</span>
        )}
      </>
    )
  },
  Detail(ctx) {
    if (ctx.isError) {
      // Try to extract structured error info from envelope
      const envelope = ctx.result as Record<string, unknown> | undefined
      const errorObj = envelope?.error as Record<string, unknown> | undefined
      const metaObj = envelope?.meta as Record<string, unknown> | undefined
      const errMsg =
        typeof errorObj?.message === 'string'
          ? errorObj.message
          : typeof ctx.result?.error === 'string'
            ? ctx.result.error
            : 'Write failed'
      // hint can be in error.hint (from toolErrorJson) or meta.hint
      const hint =
        typeof errorObj?.hint === 'string'
          ? errorObj.hint
          : typeof metaObj?.hint === 'string'
            ? metaObj.hint
            : undefined

      return (
        <div className="px-3 py-2">
          <div className="rounded-md border border-red-100 bg-red-50 p-2 text-xs text-red-600 dark:border-red-900/30 dark:bg-red-900/20 dark:text-red-400">
            {errMsg}
          </div>
          {hint && (
            <div className="mt-1.5 whitespace-pre-wrap rounded-md border border-neutral-100 bg-neutral-50 p-2 font-mono text-xs text-neutral-400 text-neutral-600 dark:border-neutral-700 dark:bg-neutral-800/50 dark:text-neutral-400">
              {hint}
            </div>
          )}
        </div>
      )
    }

    const path = typeof ctx.args.path === 'string' ? ctx.args.path : undefined
    const content = typeof ctx.args.content === 'string' ? ctx.args.content : undefined

    if (!content) {
      if (ctx.isExecuting || ctx.isStreaming)
        return <StreamingSkeleton widths={[50, 65, 45, 55, 40]} gap="space-y-1.5" />
      return <div className="px-3 py-2 text-xs text-neutral-400">No content</div>
    }

    return <ContentPreview singlePath={path} content={content} isStreaming={ctx.isStreaming} />
  },
})

function extractAction(ctx: ToolRenderCtx): string | undefined {
  const data = ctx.result?.data as Record<string, unknown> | undefined
  if (data && typeof data.action === 'string') {
    return data.action === 'create'
      ? 'new file'
      : data.action === 'modify'
        ? 'overwritten'
        : data.action
  }
  return undefined
}

// ── Comment type ──────────────────────────────────────────────────

interface LineComment {
  id: string
  startLine: number
  endLine: number
  text: string
}

// ── ContentPreview with git-diff-style comments ───────────────────

function ContentPreview({
  singlePath,
  content,
  isStreaming,
}: {
  singlePath?: string
  content: string
  isStreaming?: boolean
}) {
  const lines = content.split('\n')
  const total = lines.length
  const initialPreview = 30
  const loadMoreStep = 50

  const [visibleCount, setVisibleCount] = useState(Math.min(initialPreview, total))
  const lnWidth = String(total).length
  const remaining = total - visibleCount
  const [isFullscreen, setIsFullscreen] = useState(false)

  // Esc to exit fullscreen
  useEffect(() => {
    if (!isFullscreen) return
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsFullscreen(false)
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [isFullscreen])

  // ── Selection state (click / shift+click on line numbers) ──
  const anchorRef = useRef<number | null>(null)
  const [selectedRange, setSelectedRange] = useState<{ start: number; end: number } | null>(null)

  // ── Composer state ──
  const [composerRange, setComposerRange] = useState<{ start: number; end: number } | null>(null)
  const [composerText, setComposerText] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  // ── Comments ──
  const [comments, setComments] = useState<LineComment[]>([])
  const { sendMessage } = useConversationActions()

  // Set of lines covered by any comment
  const commentLineSet = useMemo(() => {
    const set = new Set<number>()
    for (const c of comments) {
      for (let i = c.startLine; i <= c.endLine; i++) set.add(i)
    }
    return set
  }, [comments])

  // ── Line number click handler ──
  const handleLineClick = useCallback((lineIndex: number, event: React.MouseEvent) => {
    const isShift = event.shiftKey

    if (isShift && anchorRef.current !== null) {
      // Shift+Click: extend selection from anchor
      const start = Math.min(anchorRef.current, lineIndex)
      const end = Math.max(anchorRef.current, lineIndex)
      setSelectedRange({ start, end })
      setComposerRange({ start, end })
      setComposerText((prev) => prev) // keep existing text
    } else {
      // Normal click: new anchor, single line
      anchorRef.current = lineIndex
      const range = { start: lineIndex, end: lineIndex }
      setSelectedRange(range)
      setComposerRange(range)
      setComposerText('')
    }
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [])

  // ── Add comment ──
  const addComment = useCallback(() => {
    if (!composerRange || !composerText.trim()) return
    const comment: LineComment = {
      id: `${composerRange.start}-${composerRange.end}:${Date.now()}`,
      startLine: composerRange.start,
      endLine: composerRange.end,
      text: composerText.trim(),
    }
    setComments((prev) => [...prev, comment].sort((a, b) => a.startLine - b.startLine))
    setComposerRange(null)
    setComposerText('')
    setSelectedRange(null)
  }, [composerRange, composerText])

  // ── Remove comment ──
  const removeComment = useCallback((id: string) => {
    setComments((prev) => prev.filter((c) => c.id !== id))
  }, [])

  // ── Send all comments ──
  const handleSendAll = useCallback(() => {
    if (comments.length === 0) return
    const filePath = singlePath ?? 'file'
    const parts = comments.map((c) => {
      const snippet = lines.slice(c.startLine, c.endLine + 1).join('\n')
      const rangeLabel =
        c.startLine === c.endLine ? `L${c.startLine + 1}` : `L${c.startLine + 1}-${c.endLine + 1}`
      return `**${rangeLabel}**:\n\`\`\`\n${snippet}\n\`\`\`\n> ${c.text}`
    })
    const message = `📝 对 \`${filePath}\` 的 ${comments.length} 条评论：\n\n${parts.join('\n\n')}`
    sendMessage(message)
    setComments([])
    setComposerRange(null)
    setSelectedRange(null)
  }, [comments, singlePath, lines, sendMessage])

  // Find comment that ends on a given line (for inline rendering)
  const getCommentEndingAt = useCallback(
    (lineIndex: number): LineComment | undefined => {
      return comments.find((c) => c.endLine === lineIndex)
    },
    [comments]
  )

  return (
    <div className="space-y-2 px-3 py-2">
      {singlePath && (
        <div className="flex items-center gap-2">
          <div className="flex-1 truncate font-mono text-xs text-neutral-400 text-neutral-500 dark:text-neutral-500">
            {singlePath}
          </div>
          <button
            type="button"
            onClick={() => setIsFullscreen(true)}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-600 dark:hover:bg-neutral-800 dark:hover:text-neutral-300"
            title="全屏查看"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      <div className="select-none overflow-hidden rounded-md border border-neutral-100 bg-white dark:border-neutral-800 dark:bg-neutral-900">
        <div className="p-2 font-mono text-xs leading-5">
          {lines.slice(0, visibleCount).map((line, i) => {
            const isSelected =
              selectedRange !== null && i >= selectedRange.start && i <= selectedRange.end
            const isCommented = commentLineSet.has(i)
            const commentEndingHere = getCommentEndingAt(i)
            const isComposerTarget =
              composerRange !== null && i >= composerRange.start && i <= composerRange.end

            return (
              <div key={i}>
                {/* Code line */}
                <div className="group/line flex items-start">
                  {/* Line number — clickable for selection */}
                  <span
                    onClick={(e) => handleLineClick(i, e)}
                    className={`shrink-0 cursor-pointer pr-3 text-right transition-colors ${
                      isSelected
                        ? 'bg-blue-100 text-blue-600 dark:bg-blue-900/40 dark:text-blue-400'
                        : isCommented
                          ? 'font-bold text-amber-500 hover:bg-neutral-100 dark:text-amber-400 dark:hover:bg-neutral-800'
                          : 'text-neutral-300 text-neutral-700 hover:bg-neutral-100 dark:text-neutral-700 dark:hover:bg-neutral-800'
                    }`}
                    style={{ minWidth: lnWidth + 'ch' }}
                    title="点击选中行，Shift+点击多行选中"
                  >
                    {i + 1}
                  </span>
                  {/* Comment indicator */}
                  <span className="w-5 shrink-0 text-center">
                    {commentEndingHere && (
                      <MessageSquare className="inline h-2.5 w-2.5 text-amber-400 dark:text-amber-500" />
                    )}
                  </span>
                  {/* Line content */}
                  <span
                    className={`min-w-0 whitespace-pre-wrap break-all ${
                      isSelected || isComposerTarget
                        ? 'bg-blue-50 text-blue-700 dark:bg-blue-900/15 dark:text-blue-300'
                        : isCommented
                          ? 'bg-amber-50/50 text-neutral-400 text-neutral-600 dark:bg-amber-950/10 dark:text-neutral-400'
                          : 'text-neutral-400 text-neutral-600 dark:text-neutral-400'
                    }`}
                  >
                    {line || '\u00A0'}
                  </span>
                </div>

                {/* Inline comment preview — only on the last line of the range */}
                {commentEndingHere && !isComposerTarget && (
                  <div className="mb-0.5 ml-6 flex items-start gap-1 border-l-2 border-amber-300 py-0.5 pl-2 dark:border-amber-600">
                    {commentEndingHere.startLine !== commentEndingHere.endLine && (
                      <span className="shrink-0 text-[10px] text-amber-400 dark:text-amber-500">
                        L{commentEndingHere.startLine + 1}-{commentEndingHere.endLine + 1}
                      </span>
                    )}
                    <span className="min-w-0 flex-1 whitespace-pre-wrap break-all text-[11px] text-amber-700 dark:text-amber-400">
                      {commentEndingHere.text}
                    </span>
                    <button
                      type="button"
                      onClick={() => removeComment(commentEndingHere.id)}
                      className="shrink-0 p-0.5 text-neutral-400 transition-colors hover:text-red-500"
                      title="删除评论"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}

                {/* Inline composer — appears right below the selected range */}
                {isComposerTarget && composerRange && i === composerRange.end && (
                  <div className="mb-0.5 ml-6 border-l-2 border-blue-400 py-1.5 pl-2 dark:border-blue-500">
                    <div className="mb-1 flex items-center gap-2">
                      <MessageSquarePlus className="h-3 w-3 shrink-0 text-blue-500" />
                      <span className="shrink-0 text-[11px] font-medium text-blue-500 dark:text-blue-400">
                        {composerRange.start === composerRange.end
                          ? `L${composerRange.start + 1}`
                          : `L${composerRange.start + 1}-${composerRange.end + 1}`}
                      </span>
                      <div className="flex-1" />
                      <kbd className="shrink-0 rounded border border-neutral-200 px-1 text-[10px] text-neutral-400 text-neutral-500 dark:border-neutral-600 dark:text-neutral-500">
                        ⌘↵
                      </kbd>
                      <button
                        type="button"
                        onClick={() => {
                          setComposerRange(null)
                          setComposerText('')
                          setSelectedRange(null)
                        }}
                        className="flex h-5 w-5 items-center justify-center rounded text-neutral-400 text-neutral-500 transition-colors hover:bg-neutral-200 hover:text-neutral-600 dark:text-neutral-500 dark:hover:bg-neutral-700 dark:hover:text-neutral-300"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                    <div className="flex items-start gap-2">
                      <textarea
                        ref={textareaRef}
                        value={composerText}
                        onChange={(e) => setComposerText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            setComposerRange(null)
                            setComposerText('')
                            setSelectedRange(null)
                          } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                            e.preventDefault()
                            addComment()
                          }
                        }}
                        placeholder="添加评论…"
                        autoFocus
                        rows={2}
                        className="min-h-[44px] flex-1 resize-none rounded border border-neutral-200 bg-white px-2 py-1 text-[13px] leading-snug text-neutral-800 outline-none focus:border-blue-400 dark:border-neutral-600 dark:bg-neutral-800 dark:text-foreground dark:focus:border-blue-500"
                      />
                      <button
                        type="button"
                        onClick={addComment}
                        disabled={!composerText.trim()}
                        className="mt-0.5 flex h-7 items-center rounded-md bg-neutral-900 px-2.5 text-[12px] font-medium text-white transition-colors hover:bg-neutral-700 disabled:opacity-30 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-200"
                      >
                        添加
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
        {isStreaming && (
          <div className="flex items-center gap-1.5 border-t border-neutral-100 px-2 py-1.5 dark:border-neutral-800">
            <span className="inline-block h-2 w-0.5 animate-pulse bg-blue-500" />
            <span className="text-[11px] text-neutral-400">写入中…</span>
          </div>
        )}
        {!isStreaming && remaining > 0 && (
          <div className="flex items-center justify-center border-t border-neutral-100 px-2 py-1.5 dark:border-neutral-800">
            <button
              type="button"
              onClick={() => setVisibleCount(Math.min(visibleCount + loadMoreStep, total))}
              className="flex items-center gap-1 text-[11px] text-neutral-400 transition-colors hover:text-neutral-600 dark:hover:text-neutral-300"
            >
              <ChevronDown className="h-3 w-3" />
              加载更多（剩余 {remaining} 行）
            </button>
          </div>
        )}
      </div>

      {/* Comments bar + actions */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {comments.length > 0 && (
            <>
              <div className="flex min-w-0 flex-wrap gap-1.5">
                {comments.map((item) => (
                  <div
                    key={item.id}
                    className="inline-flex items-center gap-1 rounded border border-neutral-200 bg-white px-2 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-800"
                  >
                    <span className="shrink-0 font-medium text-neutral-400 text-neutral-500 dark:text-neutral-400">
                      {item.startLine === item.endLine
                        ? `L${item.startLine + 1}`
                        : `L${item.startLine + 1}-${item.endLine + 1}`}
                    </span>
                    <span
                      className="max-w-[200px] truncate text-neutral-300 text-neutral-600 dark:text-neutral-300"
                      title={item.text}
                    >
                      {item.text}
                    </span>
                    <button
                      className="shrink-0 text-neutral-400 hover:text-red-500"
                      onClick={() => removeComment(item.id)}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={handleSendAll}
                className="flex shrink-0 items-center gap-1 rounded-md bg-blue-500 px-2.5 py-1 text-xs text-white transition-colors hover:bg-blue-600"
              >
                <Send className="h-3 w-3" />
                发送 {comments.length} 条评论
              </button>
            </>
          )}
        </div>
        <CopyIconButton content={content} />
      </div>

      {/* Fullscreen overlay */}
      {isFullscreen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
          onClick={() => setIsFullscreen(false)}
        >
          <div
            className="relative flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-2xl dark:border-neutral-700 dark:bg-neutral-900"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center gap-2 border-b border-neutral-100 px-4 py-2.5 dark:border-neutral-800">
              <FilePlus className="h-4 w-4 shrink-0 text-neutral-400" />
              <span className="flex-1 truncate font-mono text-sm text-neutral-300 text-neutral-600 dark:text-neutral-300">
                {singlePath ?? 'file'}
              </span>
              <span className="shrink-0 text-xs text-neutral-400">{total} lines</span>
              {/* Fullscreen comments bar */}
              {comments.length > 0 && (
                <div className="flex shrink-0 items-center gap-2">
                  <div className="flex flex-wrap gap-1.5">
                    {comments.map((item) => (
                      <div
                        key={item.id}
                        className="inline-flex items-center gap-1 rounded border border-neutral-200 bg-neutral-50 px-2 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-800"
                      >
                        <span className="shrink-0 font-medium text-neutral-400 text-neutral-500 dark:text-neutral-400">
                          {item.startLine === item.endLine
                            ? `L${item.startLine + 1}`
                            : `L${item.startLine + 1}-${item.endLine + 1}`}
                        </span>
                        <span
                          className="max-w-[160px] truncate text-neutral-300 text-neutral-600 dark:text-neutral-300"
                          title={item.text}
                        >
                          {item.text}
                        </span>
                        <button
                          className="shrink-0 text-neutral-400 hover:text-red-500"
                          onClick={() => removeComment(item.id)}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={handleSendAll}
                    className="flex shrink-0 items-center gap-1 rounded-md bg-blue-500 px-2.5 py-1 text-xs text-white transition-colors hover:bg-blue-600"
                  >
                    <Send className="h-3 w-3" />
                    发送 {comments.length} 条评论
                  </button>
                </div>
              )}
              <CopyIconButton content={content} />
              <button
                type="button"
                onClick={() => setIsFullscreen(false)}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-600 dark:hover:bg-neutral-800 dark:hover:text-neutral-300"
                title="退出全屏 (Esc)"
              >
                <Minimize2 className="h-4 w-4" />
              </button>
            </div>
            {/* Code body — full interactive comment support */}
            <div className="flex-1 select-none overflow-auto p-4 font-mono text-[13px] leading-5">
              {lines.map((line, i) => {
                const isSelected =
                  selectedRange !== null && i >= selectedRange.start && i <= selectedRange.end
                const isCommented = commentLineSet.has(i)
                const commentEndingHere = getCommentEndingAt(i)
                const isComposerTarget =
                  composerRange !== null && i >= composerRange.start && i <= composerRange.end

                return (
                  <div key={i}>
                    {/* Code line */}
                    <div className="group/line flex items-start">
                      {/* Line number — clickable */}
                      <span
                        onClick={(e) => handleLineClick(i, e)}
                        className={`shrink-0 cursor-pointer pr-4 text-right transition-colors ${
                          isSelected
                            ? 'bg-blue-100 text-blue-600 dark:bg-blue-900/40 dark:text-blue-400'
                            : isCommented
                              ? 'font-bold text-amber-500 hover:bg-neutral-100 dark:text-amber-400 dark:hover:bg-neutral-800'
                              : 'text-neutral-300 text-neutral-600 hover:bg-neutral-100 dark:text-neutral-600 dark:hover:bg-neutral-800'
                        }`}
                        style={{ minWidth: lnWidth + 'ch' }}
                        title="点击选中行，Shift+点击多行选中"
                      >
                        {i + 1}
                      </span>
                      {/* Comment indicator */}
                      <span className="w-5 shrink-0 text-center">
                        {commentEndingHere && (
                          <MessageSquare className="inline h-2.5 w-2.5 text-amber-400 dark:text-amber-500" />
                        )}
                      </span>
                      {/* Line content */}
                      <span
                        className={`min-w-0 whitespace-pre-wrap break-all ${
                          isSelected || isComposerTarget
                            ? 'bg-blue-50 text-blue-700 dark:bg-blue-900/15 dark:text-blue-300'
                            : isCommented
                              ? 'bg-amber-50/50 text-neutral-400 text-neutral-600 dark:bg-amber-950/10 dark:text-neutral-400'
                              : 'text-neutral-400 text-neutral-600 dark:text-neutral-400'
                        }`}
                      >
                        {line || '\u00A0'}
                      </span>
                    </div>

                    {/* Inline comment preview with delete */}
                    {commentEndingHere && !isComposerTarget && (
                      <div className="mb-0.5 ml-6 flex items-start gap-1 border-l-2 border-amber-300 py-0.5 pl-2 dark:border-amber-600">
                        {commentEndingHere.startLine !== commentEndingHere.endLine && (
                          <span className="shrink-0 text-[10px] text-amber-400 dark:text-amber-500">
                            L{commentEndingHere.startLine + 1}-{commentEndingHere.endLine + 1}
                          </span>
                        )}
                        <span className="min-w-0 flex-1 whitespace-pre-wrap break-all text-[11px] text-amber-700 dark:text-amber-400">
                          {commentEndingHere.text}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeComment(commentEndingHere.id)}
                          className="shrink-0 p-0.5 text-neutral-400 transition-colors hover:text-red-500"
                          title="删除评论"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    )}

                    {/* Inline composer */}
                    {isComposerTarget && composerRange && i === composerRange.end && (
                      <div className="mb-0.5 ml-6 border-l-2 border-blue-400 py-1.5 pl-2 dark:border-blue-500">
                        <div className="mb-1 flex items-center gap-2">
                          <MessageSquarePlus className="h-3 w-3 shrink-0 text-blue-500" />
                          <span className="shrink-0 text-[11px] font-medium text-blue-500 dark:text-blue-400">
                            {composerRange.start === composerRange.end
                              ? `L${composerRange.start + 1}`
                              : `L${composerRange.start + 1}-${composerRange.end + 1}`}
                          </span>
                          <div className="flex-1" />
                          <kbd className="shrink-0 rounded border border-neutral-200 px-1 text-[10px] text-neutral-400 text-neutral-500 dark:border-neutral-600 dark:text-neutral-500">
                            ⌘↵
                          </kbd>
                          <button
                            type="button"
                            onClick={() => {
                              setComposerRange(null)
                              setComposerText('')
                              setSelectedRange(null)
                            }}
                            className="flex h-5 w-5 items-center justify-center rounded text-neutral-400 text-neutral-500 transition-colors hover:bg-neutral-200 hover:text-neutral-600 dark:text-neutral-500 dark:hover:bg-neutral-700 dark:hover:text-neutral-300"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                        <div className="flex items-start gap-2">
                          <textarea
                            value={composerText}
                            onChange={(e) => setComposerText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                setComposerRange(null)
                                setComposerText('')
                                setSelectedRange(null)
                              } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                                e.preventDefault()
                                addComment()
                              }
                            }}
                            placeholder="添加评论…"
                            autoFocus
                            rows={2}
                            className="min-h-[44px] flex-1 resize-none rounded border border-neutral-200 bg-white px-2 py-1 text-[13px] leading-snug text-neutral-800 outline-none focus:border-blue-400 dark:border-neutral-600 dark:bg-neutral-800 dark:text-foreground dark:focus:border-blue-500"
                          />
                          <button
                            type="button"
                            onClick={addComment}
                            disabled={!composerText.trim()}
                            className="mt-0.5 flex h-7 items-center rounded-md bg-neutral-900 px-2.5 text-[12px] font-medium text-white transition-colors hover:bg-neutral-700 disabled:opacity-30 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-200"
                          >
                            添加
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
