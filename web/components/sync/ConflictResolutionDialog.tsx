/**
 * ConflictResolutionDialog Component
 *
 * Modal dialog for resolving file conflicts during sync.
 * Users can choose which version to keep or manually merge.
 *
 * Part of Phase 4: Native Filesystem Sync - Story 4.2
 */

import React, { useState, useCallback } from 'react'
import { getWorkspaceManager, readFileFromOPFS, isImageFile } from '@/opfs'
import { type ConflictDetail } from '@/opfs/types/opfs-types'
import { useT } from '@/i18n'

export interface ConflictResolutionDialogProps {
  /** Conflict to resolve */
  conflict: ConflictDetail
  /** Callback when resolution is chosen */
  onResolve: (resolution: 'opfs' | 'native' | 'skip') => void
  /** Callback when dialog is cancelled */
  onCancel: () => void
}

/**
 * Resolution option with description
 */
interface ResolutionOption {
  value: 'opfs' | 'native' | 'skip'
  label: string
  description: string
  icon: React.ReactNode
  color: string
}

/**
 * Get resolution options based on conflict state
 */
function getResolutionOptions(
  conflict: ConflictDetail,
  t: (key: string) => string
): ResolutionOption[] {
  const options: ResolutionOption[] = []

  // OPFS version (our changes)
  options.push({
    value: 'opfs',
    label: t('settings.syncPanel.conflictResolution.keepOpfsVersion'),
    description: conflict.nativeVersion.exists
      ? t('settings.syncPanel.conflictResolution.keepOpfsDescriptionModified')
      : t('settings.syncPanel.conflictResolution.keepOpfsDescriptionNew'),
    icon: (
      <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
          d="M5 8h14M5 8a2 2 0 01-2-2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V8z"
        />
      </svg>
    ),
    color: 'blue',
  })

  // Native version (current filesystem)
  if (conflict.nativeVersion.exists) {
    options.push({
      value: 'native',
      label: t('settings.syncPanel.conflictResolution.keepNativeVersion'),
      description: t('settings.syncPanel.conflictResolution.keepNativeDescription'),
      icon: (
        <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2H5a2 2 0 00-2 2z"
          />
        </svg>
      ),
      color: 'green',
    })
  }

  // Skip this file
  options.push({
    value: 'skip',
    label: t('settings.syncPanel.conflictResolution.skipThisFile'),
    description: t('settings.syncPanel.conflictResolution.skipThisFileDescription'),
    icon: (
      <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
          d="M13 5l7 7-7 7M5 5l14 14"
        />
      </svg>
    ),
    color: 'gray',
  })

  return options
}

/**
 * Format timestamp for display
 */
function formatTimestamp(timestamp: number): string {
  const date = new Date(timestamp)
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

const PREVIEW_CHAR_LIMIT = 12000

function formatPreviewContent(
  _source: 'OPFS' | 'native',
  path: string,
  content: string | null,
  unavailableMessage: string,
  binaryMessage: string,
  noReadableMessage: string,
  emptyMessage: string,
  truncatedMessage: string
): string {
  if (unavailableMessage) return unavailableMessage
  if (content === null) {
    if (isImageFile(path)) return binaryMessage
    return noReadableMessage
  }
  if (content.length === 0) return emptyMessage
  if (content.length <= PREVIEW_CHAR_LIMIT) return content
  const truncated = content.slice(0, PREVIEW_CHAR_LIMIT)
  return `${truncated}\n\n${truncatedMessage.replace('{charCount}', String(content.length - PREVIEW_CHAR_LIMIT))}`
}

export const ConflictResolutionDialog: React.FC<ConflictResolutionDialogProps> = ({
  conflict,
  onResolve,
  onCancel,
}) => {
  const t = useT()
  const [selectedOption, setSelectedOption] = useState<'opfs' | 'native' | 'skip' | null>(null)
  const [previewContent, setPreviewContent] = useState<{
    opfs: string | null
    native: string | null
  }>({ opfs: null, native: null })
  const [loading, setLoading] = useState(false)

  const cr = {
    title: t('settings.syncPanel.conflictResolution.title'),
    conflictDescription: (path: string) =>
      t('settings.syncPanel.conflictResolution.conflictDescription', { path }),
    opfsVersionTime: t('settings.syncPanel.conflictResolution.opfsVersionTime'),
    nativeVersionTime: t('settings.syncPanel.conflictResolution.nativeVersionTime'),
    selectResolution: t('settings.syncPanel.conflictResolution.selectResolution'),
    opfsVersion: t('settings.syncPanel.conflictResolution.opfsVersion'),
    nativeVersion: t('settings.syncPanel.conflictResolution.nativeVersion'),
    noContent: t('settings.syncPanel.conflictResolution.noContent'),
    fileNotExist: t('settings.syncPanel.conflictResolution.fileNotExist'),
    binaryFilePreview: (source: string) =>
      t('settings.syncPanel.conflictResolution.binaryFilePreview', { source }),
    noReadableContent: (source: string) =>
      t('settings.syncPanel.conflictResolution.noReadableContent', { source }),
    emptyFile: (source: string) => t('settings.syncPanel.conflictResolution.emptyFile', { source }),
    contentTruncated: t('settings.syncPanel.conflictResolution.contentTruncated'),
    whyConflict: t('settings.syncPanel.conflictResolution.whyConflict'),
    conflictExplanation: t('settings.syncPanel.conflictResolution.conflictExplanation'),
    ifKeepNativeExists: t('settings.syncPanel.conflictResolution.ifKeepNativeExists'),
    ifKeepNativeNotExists: t('settings.syncPanel.conflictResolution.ifKeepNativeNotExists'),
    skipThisConflict: t('settings.syncPanel.conflictResolution.skipThisConflict'),
    applySelection: t('settings.syncPanel.conflictResolution.applySelection'),
    nativeNotConnected: t('settings.syncPanel.conflictResolution.nativeNotConnected'),
  }

  const options = getResolutionOptions(conflict, t)

  /**
   * Load file previews when dialog opens
   */
  React.useEffect(() => {
    let cancelled = false
    setSelectedOption(null)
    setPreviewContent({ opfs: null, native: null })
    const loadPreviews = async () => {
      setLoading(true)
      try {
        const nativeRead = async () => {
          if (!conflict.nativeVersion.exists) return null
          try {
            const manager = await getWorkspaceManager()
            const runtime = await manager.getWorkspace(conflict.opfsVersion.workspaceId)
            return (
              (await runtime?.readFile(conflict.path, undefined, { policy: 'prefer_native' })) ??
              null
            )
          } catch {
            return null
          }
        }
        const [opfsContent, nativeResult] = await Promise.all([
          readFileFromOPFS(conflict.opfsVersion.workspaceId, conflict.path),
          nativeRead(),
        ])
        if (cancelled) return
        const nativeConnected = nativeResult?.source === 'native'
        const nativeContent =
          nativeConnected && typeof nativeResult.content === 'string' ? nativeResult.content : null

        const binaryMessage = t('settings.syncPanel.conflictResolution.binaryFilePreview', {
          source: 'OPFS',
        })
        const noReadableMessage = t('settings.syncPanel.conflictResolution.noReadableContent', {
          source: 'OPFS',
        })
        const emptyMessage = t('settings.syncPanel.conflictResolution.emptyFile', {
          source: 'OPFS',
        })
        const truncatedMessage = t('settings.syncPanel.conflictResolution.contentTruncated')
        const nativeNotConnected = t('settings.syncPanel.conflictResolution.nativeNotConnected')
        const nativeVersionLabel = t('settings.syncPanel.conflictResolution.nativeVersion')

        setPreviewContent({
          opfs: formatPreviewContent(
            'OPFS',
            conflict.path,
            opfsContent,
            '',
            binaryMessage,
            noReadableMessage,
            emptyMessage,
            truncatedMessage
          ),
          native: conflict.nativeVersion.exists
            ? formatPreviewContent(
                'native',
                conflict.path,
                nativeContent,
                nativeConnected ? '' : nativeNotConnected,
                t('settings.syncPanel.conflictResolution.binaryFilePreview', {
                  source: nativeVersionLabel,
                }),
                t('settings.syncPanel.conflictResolution.noReadableContent', {
                  source: nativeVersionLabel,
                }),
                t('settings.syncPanel.conflictResolution.emptyFile', {
                  source: nativeVersionLabel,
                }),
                truncatedMessage
              )
            : null,
        })
      } catch (err) {
        if (!cancelled) console.error('Failed to load previews:', err)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void loadPreviews()
    return () => {
      cancelled = true
    }
  }, [conflict, t])

  /**
   * Handle resolution selection
   */
  const handleResolve = useCallback(() => {
    if (selectedOption && (selectedOption !== 'native' || conflict.nativeVersion.exists)) {
      onResolve(selectedOption)
    }
  }, [selectedOption, onResolve, conflict.nativeVersion.exists])

  /**
   * Handle skip all
   */
  const handleSkipAll = useCallback(() => {
    onResolve('skip')
  }, [onResolve])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
      <div className="mx-4 flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-card shadow-2xl dark:bg-card">
        {/* Header */}
        <div className="border border-b bg-muted px-6 py-4 dark:border-border dark:bg-muted">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-warning-bg">
                <svg
                  className="h-6 w-6 text-warning"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M12 9v2m0 3h.01M12 9a3 3 0 01-3 3v5a3 3 0 013 3 3 3 0 013-3v-5m3 6h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                  />
                </svg>
              </div>
              <div>
                <h2 className="text-lg font-semibold text-secondary dark:text-foreground">
                  {cr.title}
                </h2>
                <p className="text-tertiary mt-0.5 text-sm dark:text-muted">
                  {cr.conflictDescription(conflict.path)}
                </p>
              </div>
            </div>
            <button
              onClick={onCancel}
              className="text-tertiary transition-colors hover:text-neutral-600 dark:text-muted dark:hover:text-muted"
            >
              <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </button>
          </div>

          {/* Conflict metadata */}
          <div className="mt-4 flex items-center gap-6 text-sm">
            <div className="flex items-center gap-2">
              <span className="text-tertiary dark:text-muted">{cr.opfsVersionTime}</span>
              <span className="font-medium text-secondary dark:text-foreground">
                {formatTimestamp(conflict.opfsVersion.mtime)}
              </span>
            </div>
            {conflict.nativeVersion.mtime && (
              <div className="flex items-center gap-2">
                <span className="text-tertiary dark:text-muted">{cr.nativeVersionTime}</span>
                <span className="font-medium text-secondary dark:text-foreground">
                  {formatTimestamp(conflict.nativeVersion.mtime)}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-auto p-6">
          <div className="mb-6 grid grid-cols-1 gap-4 lg:grid-cols-3">
            {/* Resolution Options */}
            <div className="space-y-3 lg:col-span-1">
              <h3 className="mb-3 text-sm font-medium text-secondary dark:text-muted">
                {cr.selectResolution}
              </h3>
              {options.map((option) => (
                <button
                  key={option.value}
                  onClick={() => setSelectedOption(option.value)}
                  className={`w-full rounded-lg border-2 p-4 text-left transition-all ${
                    selectedOption === option.value
                      ? `border-${option.color}-500 bg-${option.color}-50`
                      : 'border bg-card hover:border-neutral-300 dark:border-border dark:hover:border-border'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <div
                      className={`h-10 w-10 flex-shrink-0 rounded-lg bg-${option.color}-100 flex items-center justify-center text-${option.color}-600`}
                    >
                      {option.icon}
                    </div>
                    <div className="min-w-0 flex-1">
                      <h4
                        className={`text-sm font-medium ${
                          selectedOption === option.value
                            ? `text-${option.color}-900`
                            : 'text-secondary dark:text-foreground'
                        }`}
                      >
                        {option.label}
                      </h4>
                      <p
                        className={`mt-1 text-xs ${
                          selectedOption === option.value
                            ? `text-${option.color}-700`
                            : 'text-tertiary dark:text-muted'
                        }`}
                      >
                        {option.description}
                      </p>
                    </div>
                  </div>
                </button>
              ))}
            </div>

            {/* Preview Panels */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:col-span-2">
              {/* OPFS Version Preview */}
              <div className="flex flex-col overflow-hidden rounded-lg bg-muted dark:bg-muted">
                <div className="border border-b bg-primary-50 px-3 py-2 dark:border-border dark:bg-primary-100/30">
                  <h4 className="text-sm font-medium text-primary-700">{cr.opfsVersion}</h4>
                </div>
                <div className="flex-1 overflow-auto bg-card p-4 dark:bg-card">
                  {loading ? (
                    <div className="flex h-full items-center justify-center">
                      <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary-500 border-t-transparent" />
                    </div>
                  ) : previewContent.opfs ? (
                    <pre className="whitespace-pre-wrap break-all font-mono text-xs text-secondary dark:text-muted">
                      {previewContent.opfs}
                    </pre>
                  ) : (
                    <div className="text-tertiary flex h-full items-center justify-center text-sm dark:text-muted">
                      {cr.noContent}
                    </div>
                  )}
                </div>
              </div>

              {/* Native Version Preview */}
              <div className="flex flex-col overflow-hidden rounded-lg bg-muted dark:bg-muted">
                <div className="border border-b bg-success-bg px-3 py-2 dark:border-border dark:bg-success-200/10">
                  <h4 className="text-sm font-medium text-green-900">{cr.nativeVersion}</h4>
                </div>
                <div className="flex-1 overflow-auto bg-card p-4 dark:bg-card">
                  {loading ? (
                    <div className="flex h-full items-center justify-center">
                      <div className="h-6 w-6 animate-spin rounded-full border-2 border-green-500 border-t-transparent" />
                    </div>
                  ) : previewContent.native ? (
                    <pre className="whitespace-pre-wrap break-all font-mono text-xs text-secondary dark:text-muted">
                      {previewContent.native}
                    </pre>
                  ) : (
                    <div className="text-tertiary flex h-full items-center justify-center text-sm dark:text-muted">
                      {conflict.nativeVersion.exists ? cr.noContent : cr.fileNotExist}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Conflict explanation */}
          <div className="rounded-lg border border-warning bg-warning-bg p-4 dark:border-warning dark:bg-warning-bg">
            <div className="flex items-start gap-3">
              <svg
                className="mt-0.5 h-5 w-5 flex-shrink-0 text-warning"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                />
              </svg>
              <div className="flex-1">
                <h4 className="mb-1 text-sm font-medium text-warning dark:text-warning-200">
                  {cr.whyConflict}
                </h4>
                <p className="text-xs leading-relaxed text-warning dark:text-warning">
                  {cr.conflictExplanation}
                  {conflict.nativeVersion.exists ? cr.ifKeepNativeExists : cr.ifKeepNativeNotExists}
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="border border-t bg-muted px-6 py-4 dark:border-border dark:bg-muted">
          <div className="flex items-center justify-between">
            <button
              onClick={handleSkipAll}
              className="text-sm text-neutral-600 transition-colors hover:text-primary dark:text-muted dark:hover:text-muted"
            >
              {cr.skipThisConflict}
            </button>
            <div className="flex items-center gap-3">
              <button
                onClick={onCancel}
                className="rounded-lg border bg-card px-4 py-2 text-sm font-medium text-secondary transition-all hover:bg-muted dark:border-border dark:bg-card dark:text-muted dark:hover:bg-muted"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={handleResolve}
                disabled={
                  !selectedOption || (selectedOption === 'native' && !conflict.nativeVersion.exists)
                }
                className="flex items-center gap-2 rounded-lg bg-primary-600 px-5 py-2 text-sm font-medium text-white transition-all hover:bg-primary-700 disabled:cursor-not-allowed disabled:bg-primary-100"
              >
                <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M5 13l4 4L19 7m0 0l-7-7 7"
                  />
                </svg>
                {cr.applySelection}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
