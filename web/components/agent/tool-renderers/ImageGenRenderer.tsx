/**
 * Renderer for `generate_image` tool — image generation with inline preview.
 *
 * Successful results render chrome-less as conversation media via `Inline`
 * so the generated image is visible directly in the transcript, not hidden
 * behind a tool-call card. Running/error states keep the card (Summary/Detail).
 */

import { useState, useEffect, useRef, useCallback } from 'react'
import { ImageIcon, Download, Loader2 } from 'lucide-react'
import { CopyIconButton } from '../CopyIconButton'
import { Lightbox } from '../Lightbox'
import { registerRenderer } from './registry'
import type { ToolRenderCtx } from './types'
import { readAssetBlob, downloadAssetBlob } from '../asset-utils'
import { useT } from '@/i18n'
import { useSettingsStore } from '@/store/settings.store'

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Truncate prompt for summary display */
function truncatePrompt(prompt: string, maxLen = 60): string {
  if (prompt.length <= maxLen) return prompt
  return prompt.slice(0, maxLen).trim() + '…'
}

/** Extract result data from the tool envelope */
interface ImageGenResult {
  path: string
  mimeType: string
  description: string
  count: number
  paths: string[]
  message: string
}

function extractResult(ctx: ToolRenderCtx): ImageGenResult | null {
  const data = ctx.result?.data as Record<string, unknown> | undefined
  if (!data) return null
  return {
    path: typeof data.path === 'string' ? data.path : '',
    mimeType: typeof data.mimeType === 'string' ? data.mimeType : 'image/png',
    description: typeof data.description === 'string' ? data.description : '',
    count: typeof data.count === 'number' ? data.count : 1,
    paths: Array.isArray(data.paths) ? (data.paths as string[]) : [],
    message: typeof data.message === 'string' ? data.message : '',
  }
}

/** Strip "assets/" prefix from path to get the relative OPFS path */
function toRelativePath(p: string): string {
  if (p.startsWith('assets/')) return p.slice('assets/'.length)
  return p
}

function fileNameFromPath(p: string): string {
  return p.split('/').pop() || p
}

// ─── Inline Image Preview ───────────────────────────────────────────────────

function InlineImage({ assetPath, alt }: { assetPath: string; alt: string }) {
  const t = useT()
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState(false)
  const [open, setOpen] = useState(false)
  const urlRef = useRef<string | null>(null)
  const relativePath = toRelativePath(assetPath)

  // Cleanup blob URL on unmount
  useEffect(() => {
    return () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current)
    }
  }, [])

  // Load image from OPFS
  useEffect(() => {
    let cancelled = false
    readAssetBlob(relativePath).then((blob) => {
      if (blob && !cancelled) {
        const objectUrl = URL.createObjectURL(blob)
        urlRef.current = objectUrl
        setUrl(objectUrl)
      } else if (!cancelled) {
        setError(true)
      }
    })
    return () => {
      cancelled = true
    }
  }, [relativePath])

  if (error) {
    return (
      <div className="flex items-center gap-2 rounded-md bg-red-50 px-3 py-2 text-xs text-red-600 dark:bg-red-900/20 dark:text-red-400">
        <ImageIcon className="h-3.5 w-3.5 shrink-0" />
        <span>
          {t('conversation.imageGen.imageNotFound', { name: fileNameFromPath(assetPath) })}
        </span>
      </div>
    )
  }

  if (!url) {
    return (
      <div className="flex aspect-video w-full max-w-[480px] items-center justify-center rounded-md bg-neutral-100 dark:bg-neutral-800">
        <Loader2 className="h-6 w-6 animate-spin text-neutral-400" />
      </div>
    )
  }

  return (
    <>
      <div className="group/img relative w-full max-w-[480px] overflow-hidden rounded-md bg-neutral-50 dark:bg-neutral-900">
        <img
          src={url}
          alt={alt}
          className="w-full cursor-zoom-in object-contain"
          onClick={() => setOpen(true)}
        />
      </div>
      {open && <Lightbox src={url} alt={alt} onClose={() => setOpen(false)} />}
    </>
  )
}

// ── generate_image renderer ──

function ImageGenSummary(ctx: ToolRenderCtx) {
  const t = useT()
  const prompt = typeof ctx.args.prompt === 'string' ? ctx.args.prompt : ''
  const result = extractResult(ctx)

  if (ctx.isStreaming) {
    return (
      <>
        <code className="font-medium text-neutral-700 dark:text-foreground">generate_image</code>
        {prompt && (
          <span className="inline-block max-w-[200px] truncate align-bottom text-neutral-400 text-neutral-500 dark:text-neutral-500">
            &quot;{truncatePrompt(prompt)}&quot;
          </span>
        )}
        <span className="text-xs text-blue-500">…</span>
      </>
    )
  }

  if (ctx.isExecuting) {
    return (
      <>
        <code className="font-medium text-neutral-700 dark:text-foreground">generate_image</code>
        {prompt && (
          <span className="inline-block max-w-[200px] truncate align-bottom text-neutral-400 text-neutral-500 dark:text-neutral-500">
            &quot;{truncatePrompt(prompt)}&quot;
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-blue-400 opacity-75" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-blue-500" />
          </span>
          <span className="text-xs text-blue-500">{t('conversation.imageGen.generating')}</span>
        </span>
      </>
    )
  }

  if (ctx.isError) {
    const errMsg = (ctx.result?.error as Record<string, unknown>)?.message
    return (
      <>
        <code className="font-medium text-red-600 dark:text-red-400">generate_image</code>
        {prompt && (
          <span className="inline-block max-w-[160px] truncate align-bottom text-neutral-400 text-neutral-500 dark:text-neutral-500">
            &quot;{truncatePrompt(prompt)}&quot;
          </span>
        )}
        <span className="ml-auto max-w-[200px] shrink-0 truncate text-xs text-red-500">
          {typeof errMsg === 'string' ? errMsg : t('conversation.imageGen.generationFailedShort')}
        </span>
      </>
    )
  }

  // Success
  return (
    <>
      <code className="font-medium text-neutral-700 dark:text-foreground">generate_image</code>
      {prompt && (
        <span className="inline-block max-w-[200px] truncate align-bottom text-neutral-400 text-neutral-500 dark:text-neutral-500">
          &quot;{truncatePrompt(prompt)}&quot;
        </span>
      )}
      {result && (
        <span className="ml-auto shrink-0 text-xs text-neutral-400">
          {result.count > 1
            ? t('conversation.imageGen.imageCount', { count: result.count })
            : `✓ ${t('conversation.imageGen.imageReady')}`}
        </span>
      )}
    </>
  )
}

function ImageGenInlineView({ ctx }: { ctx: ToolRenderCtx }) {
  const t = useT()
  const settingAspectRatio = useSettingsStore((s) => s.imageGenAspectRatio)
  const argAspectRatio = typeof ctx.args.aspect_ratio === 'string' ? ctx.args.aspect_ratio : ''

  if (ctx.isStreaming || ctx.isExecuting) {
    return (
      <ImageGenGenerating
        aspectRatio={argAspectRatio || settingAspectRatio || '1:1'}
        label={t('conversation.imageGen.generating')}
      />
    )
  }
  if (ctx.isError) return null

  const result = extractResult(ctx)
  if (!result) return null
  const paths = (result.paths.length > 0 ? result.paths : result.path ? [result.path] : []).map(
    toRelativePath
  )
  if (paths.length === 0) return null
  const prompt = typeof ctx.args.prompt === 'string' ? ctx.args.prompt : ''
  const description = result.description || prompt || t('conversation.imageGen.generatedImageAlt')
  return (
    <div className="space-y-3">
      {paths.map((p, i) => (
        <GeneratedImageInline
          key={p}
          assetPath={p}
          alt={paths.length > 1 ? `${description} (${i + 1}/${paths.length})` : description}
        />
      ))}
    </div>
  )
}

function ImageGenDetail(ctx: ToolRenderCtx) {
  const t = useT()
  const prompt = typeof ctx.args.prompt === 'string' ? ctx.args.prompt : ''
  const aspectRatio = typeof ctx.args.aspect_ratio === 'string' ? ctx.args.aspect_ratio : ''
  const result = extractResult(ctx)

  if (ctx.isExecuting) {
    return (
      <div className="space-y-3 px-3 py-4">
        <div className="text-xs text-neutral-400 text-neutral-500 dark:text-neutral-400">
          {prompt}
          {aspectRatio && <span className="ml-2 text-neutral-400">({aspectRatio})</span>}
        </div>
        <div className="flex items-center gap-2 text-xs text-blue-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {t('conversation.imageGen.generating')}
        </div>
        {/* Skeleton placeholder */}
        <div className="aspect-video w-full max-w-[480px] animate-pulse rounded-md bg-neutral-200 dark:bg-neutral-800" />
      </div>
    )
  }

  if (ctx.isError) {
    const errMsg = (ctx.result?.error as Record<string, unknown>)?.message
    return (
      <div className="space-y-2 px-3 py-2">
        <div className="text-xs text-neutral-400 text-neutral-500 dark:text-neutral-400">
          {prompt}
          {aspectRatio && <span className="ml-2 text-neutral-400">({aspectRatio})</span>}
        </div>
        <div className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-600 dark:bg-red-900/20 dark:text-red-400">
          {typeof errMsg === 'string' ? errMsg : t('conversation.imageGen.generationFailed')}
        </div>
      </div>
    )
  }

  if (!result || result.paths.length === 0) {
    return (
      <div className="px-3 py-2 text-xs text-neutral-400 text-neutral-500 dark:text-neutral-500">
        {t('conversation.imageGen.noImageOutput')}
      </div>
    )
  }

  const paths = result.paths.map(toRelativePath)

  return (
    <div className="space-y-3 px-3 py-2">
      {/* Prompt info */}
      <div className="text-xs leading-relaxed text-neutral-400 text-neutral-500 dark:text-neutral-400">
        {prompt}
        {aspectRatio && <span className="ml-2 text-neutral-400">({aspectRatio})</span>}
      </div>

      {/* Generated images */}
      <div className="space-y-2">
        {paths.map((p, i) => (
          <ImageWithActions
            key={p}
            assetPath={p}
            alt={result.description || prompt}
            index={i}
            total={paths.length}
          />
        ))}
      </div>

      {/* Markdown reference hint */}
      {result.message && (
        <div className="flex items-start justify-between gap-2">
          <code className="break-all text-[10px] text-neutral-400 text-neutral-500 dark:text-neutral-500">
            ![{result.description || t('conversation.imageGen.generatedImageAlt')}]({result.path})
          </code>
          <CopyIconButton
            content={`![${result.description || t('conversation.imageGen.generatedImageAlt')}](${result.path})`}
          />
        </div>
      )}
    </div>
  )
}

registerRenderer({
  name: 'generate_image',
  icon: <ImageIcon className="h-3.5 w-3.5 text-neutral-400" />,
  Summary: ImageGenSummary,
  Inline: (ctx) => <ImageGenInlineView ctx={ctx} />,
  Detail: ImageGenDetail,
})

// ─── Chrome-less flow output ────────────────────────────────────────────────

/**
 * generate_image's chrome-less flow states. While the image is generating we
 * reserve a frame at the requested aspect ratio with localized status text;
 * once it succeeds the image itself takes that frame (click-to-zoom + quiet
 * download control). Running no longer mounts the tool card; failures still
 * fall back to the card so their error details stay available.
 */
function ImageGenGenerating({ aspectRatio, label }: { aspectRatio: string; label: string }) {
  const cssAspectRatio = /^\d+:\d+$/.test(aspectRatio) ? aspectRatio.replace(':', ' / ') : '1 / 1'
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex w-full max-w-[480px] items-center justify-center rounded-lg bg-neutral-100 ring-1 ring-neutral-200 dark:bg-neutral-800 dark:ring-neutral-700"
      style={{ aspectRatio: cssAspectRatio }}
    >
      <div className="flex flex-col items-center gap-2 text-neutral-500 dark:text-neutral-400">
        <Loader2 className="h-5 w-5 animate-spin" />
        <span className="text-xs font-medium">{label}</span>
      </div>
    </div>
  )
}

function GeneratedImageInline({ assetPath, alt }: { assetPath: string; alt: string }) {
  const t = useT()
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState(false)
  const [open, setOpen] = useState(false)
  const urlRef = useRef<string | null>(null)

  useEffect(() => {
    return () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    readAssetBlob(assetPath).then((blob) => {
      if (blob && !cancelled) {
        const objectUrl = URL.createObjectURL(blob)
        urlRef.current = objectUrl
        setUrl(objectUrl)
      } else if (!cancelled) {
        setError(true)
      }
    })
    return () => {
      cancelled = true
    }
  }, [assetPath])

  if (error) {
    return (
      <div className="flex w-full max-w-[480px] items-center gap-2 rounded-md bg-red-50 px-3 py-2 text-xs text-red-600 dark:bg-red-900/20 dark:text-red-400">
        <ImageIcon className="h-3.5 w-3.5 shrink-0" />
        <span>
          {t('conversation.imageGen.imageNotFound', { name: fileNameFromPath(assetPath) })}
        </span>
      </div>
    )
  }

  return (
    <>
      <div className="group/img relative w-full max-w-[480px] overflow-hidden rounded-lg bg-neutral-100 ring-1 ring-neutral-200 dark:bg-neutral-800 dark:ring-neutral-700">
        {url ? (
          <>
            <img
              src={url}
              alt={alt}
              className="block h-auto w-full cursor-zoom-in object-contain"
              onClick={() => setOpen(true)}
            />
            <div className="pointer-events-none absolute inset-0 flex items-end justify-end p-2 opacity-0 transition-opacity focus-within:opacity-100 group-hover/img:opacity-100 max-sm:opacity-100">
              <button
                type="button"
                onClick={() => void downloadAssetBlob(assetPath, fileNameFromPath(assetPath))}
                title={t('conversation.imageGen.downloadImage')}
                aria-label={t('conversation.imageGen.downloadImage')}
                className="pointer-events-auto rounded-md bg-white/90 p-1.5 text-neutral-700 shadow-sm transition-colors hover:bg-white dark:bg-neutral-800/90 dark:text-neutral-200 dark:hover:bg-neutral-700"
              >
                <Download className="h-4 w-4" />
              </button>
            </div>
          </>
        ) : (
          <div className="flex aspect-video w-full items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-neutral-300 dark:text-neutral-600" />
          </div>
        )}
      </div>
      {open && url && <Lightbox src={url} alt={alt} onClose={() => setOpen(false)} />}
    </>
  )
}

function ImageWithActions({
  assetPath,
  alt,
  index,
  total,
}: {
  assetPath: string
  alt: string
  index: number
  total: number
}) {
  const t = useT()
  const handleDownload = useCallback(() => {
    downloadAssetBlob(assetPath, fileNameFromPath(assetPath))
  }, [assetPath])

  const label =
    total > 1 ? t('conversation.imageGen.imageOfTotal', { index: index + 1, total }) : undefined

  return (
    <div className="space-y-1.5">
      {label && (
        <div className="text-[10px] text-neutral-400 text-neutral-500 dark:text-neutral-500">
          {label}
        </div>
      )}
      {/* Block + explicit width, NOT inline-block: a shrink-to-fit wrapper
          around a percentage-width img collapses to 0px while the blob loads
          (and loading=lazy never fires on a zero-area box — deadlock). */}
      <div className="relative block w-full max-w-[480px]">
        <InlineImage assetPath={assetPath} alt={alt} />
      </div>
      <div className="flex items-center gap-2">
        <span className="truncate text-[10px] text-neutral-400 text-neutral-500 dark:text-neutral-500">
          {fileNameFromPath(assetPath)}
        </span>
        <button
          type="button"
          onClick={handleDownload}
          className="rounded p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-600 dark:hover:bg-neutral-800 dark:hover:text-neutral-300"
          title={t('conversation.imageGen.downloadImage')}
          aria-label={t('conversation.imageGen.downloadImage')}
        >
          <Download className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  )
}
