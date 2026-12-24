/**
 * ImageGenDropdown — combined image provider + image model + aspect ratio selector.
 *
 * A single button in the top bar that opens a popover with:
 *   - Provider selector: follow the current chat provider (legacy default), or
 *     pin a dedicated image generation provider (settings.imageGenProvider)
 *   - Model list for the target provider; Codex OAuth is fixed to
 *     CODEX_IMAGE_MODEL_ID (no model picker)
 *   - Manual model id entry for non-Codex targets
 *   - Bottom section: aspect ratio grid
 *
 * Visibility always comes from the canonical isImageGenAvailable() gate — the
 * filtered list is only the picker UI for the resolved target provider.
 */

import { useState, useRef, useEffect, useMemo, useCallback } from 'react'
import { Icon } from '@/components/icons/hgi'
import { useSettingsStore } from '@/store/settings.store'
import { useT } from '@/i18n'
import { getImageModels } from '@earendil-works/pi-ai'
import { CODEX_IMAGE_MODEL_ID, hasCodexImageBridge } from '@/agent/llm/image-gen'
import { isImageGenAvailable } from '@/agent/tools/image-gen.tool'
import { useExtensionStore } from '@/store/extension.store'
import { getCachedModels, onModelsUpdated } from '@/agent/providers/model-store'
import { PROVIDER_META, getProviderConfig, getProvidersByCategory } from '@/agent/providers/types'
import { hasApiKey } from '@/security/api-key-store'
import { Popover, PopoverContent, PopoverTrigger, BrandButton } from '@creatorweave/ui'

// ─── Ratio options ──────────────────────────────────────────────────────────

const RATIOS = [
  { value: '1:1', label: '1:1' },
  { value: '16:9', label: '16:9' },
  { value: '9:16', label: '9:16' },
  { value: '4:3', label: '4:3' },
  { value: '3:4', label: '3:4' },
  { value: '3:2', label: '3:2' },
  { value: '2:3', label: '2:3' },
] as const

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Display model ID directly — no pretty-name transformation */
function displayModelId(modelId: string): string {
  return modelId
}

interface ModelEntry {
  id: string
  name: string
  provider: string
}

function registryImageModels(): Array<{ id: string; name: string }> {
  return getImageModels('openrouter' as any) ?? []
}

function toModelEntry(id: string, name?: string): ModelEntry {
  return {
    id,
    name: name || id,
    provider: id.includes('/') ? id.split('/')[0]! : 'other',
  }
}

function getProviderDisplayName(providerId: string): string {
  const builtin = (PROVIDER_META as Record<string, { displayName?: string }>)[providerId]
  if (builtin?.displayName) return builtin.displayName
  for (const providers of Object.values(getProvidersByCategory())) {
    const found = providers.find((p) => p.type === providerId)
    if (found?.meta.displayName) return found.meta.displayName
  }
  return providerId
}

// ─── Hooks ───────────────────────────────────────────────────────────────────

function useModelCacheVersion(): number {
  const [cacheVersion, setCacheVersion] = useState(0)
  useEffect(() => {
    return onModelsUpdated(() => setCacheVersion((v) => v + 1))
  }, [])
  return cacheVersion
}

function providerHasImageModels(providerId: string): boolean {
  if (!providerId) return false
  if (providerId === 'codex-oauth') {
    return hasCodexImageBridge() && !!getProviderConfig('codex-oauth')
  }
  const registryIds = new Set(registryImageModels().map((m) => m.id))
  const cached = getCachedModels(providerId, providerId) || getCachedModels(providerId)
  return !!cached?.some((m) => registryIds.has(m.id))
}

function codexImageProviderAvailable(): boolean {
  return hasCodexImageBridge() && !!getProviderConfig('codex-oauth')
}

function sameIds(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

interface ImageProviderChoices {
  providerIds: string[]
  canFollowCurrent: boolean
}

/**
 * Provider choices for the picker: only *configured* image-capable providers
 * are offered. Built-in metadata exists for every provider regardless of
 * whether the user configured it, and persisted model caches can outlive a
 * deleted API key, so key presence is checked before listing a provider.
 *
 * "Follow current chat provider" is only offered when the current provider can
 * actually generate images (otherwise selecting it would hide the picker with
 * no way back).
 */
function useImageProviderChoices(): ImageProviderChoices {
  const providerType = useSettingsStore((s) => s.providerType) as string
  const imageGenProvider = useSettingsStore((s) => s.imageGenProvider) || ''
  const customProviders = useSettingsStore((s) => s.customProviders)
  const providerRefreshVersion = useSettingsStore((s) => s._providerRefreshVersion) ?? 0
  const extensionStatus = useExtensionStore((s) => s.status)
  const cacheVersion = useModelCacheVersion()
  const [choices, setChoices] = useState<ImageProviderChoices>({
    providerIds: [],
    canFollowCurrent: false,
  })

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      const builtInCandidates = Object.keys(PROVIDER_META).filter((type) => {
        if (type === 'codex-oauth') return false
        // OpenRouter is the canonical image-generation provider even before
        // its catalog cache lands; other built-ins must show image capability
        // in their cached model list.
        return type === 'openrouter' || providerHasImageModels(type)
      })
      const customCandidates = (customProviders ?? []).map((cp) => cp.id)
      const keyed = await Promise.all(
        [...builtInCandidates, ...customCandidates].map(async (id) => {
          try {
            return (await hasApiKey(id)) ? id : null
          } catch {
            return null
          }
        })
      )
      const ids = keyed.filter((id): id is string => id !== null)
      if (codexImageProviderAvailable()) ids.push('codex-oauth')
      // Keep an explicitly pinned provider visible so it can always be seen
      // and changed even when its key was removed.
      if (imageGenProvider && !ids.includes(imageGenProvider)) ids.push(imageGenProvider)

      const currentConfigured = ids.includes(providerType)
      const canFollowCurrent =
        providerType === 'codex-oauth'
          ? codexImageProviderAvailable()
          : currentConfigured && providerHasImageModels(providerType)

      if (!cancelled) {
        setChoices((prev) =>
          prev.canFollowCurrent === canFollowCurrent && sameIds(prev.providerIds, ids)
            ? prev
            : { providerIds: ids, canFollowCurrent }
        )
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [
    providerType,
    imageGenProvider,
    customProviders,
    extensionStatus,
    cacheVersion,
    providerRefreshVersion,
  ])

  return choices
}

/** Model options for the resolved target provider. */
function useImageGenModelOptions(targetProvider: string, imageGenModel: string): ModelEntry[] {
  const cacheVersion = useModelCacheVersion()
  return useMemo(() => {
    void cacheVersion
    if (!targetProvider) return []
    if (targetProvider === 'codex-oauth') {
      return hasCodexImageBridge()
        ? [{ id: CODEX_IMAGE_MODEL_ID, name: CODEX_IMAGE_MODEL_ID, provider: 'openai' }]
        : []
    }
    const cached =
      getCachedModels(targetProvider, targetProvider) || getCachedModels(targetProvider)
    const cachedIds = new Set((cached ?? []).map((m) => m.id))
    // OpenRouter's catalog cache may not have been fetched yet (it is only
    // populated after visiting the settings page). Its full image list comes
    // from the bundled registry, so fall back to it when no cache exists.
    const showFullRegistry = targetProvider === 'openrouter' && !cached
    const list = registryImageModels()
      .filter((m) => showFullRegistry || cachedIds.has(m.id) || m.id === imageGenModel)
      .map((m) => toModelEntry(m.id, m.name))
    // Keep the currently selected model visible even when it is not in the
    // registry or the provider cache (manually entered ids).
    if (imageGenModel && !list.some((m) => m.id === imageGenModel)) {
      list.unshift(toModelEntry(imageGenModel))
    }
    return list
  }, [targetProvider, imageGenModel, cacheVersion])
}

/** Canonical availability gate, wrapped with reactive re-evaluation triggers. */
function useImageGenGate(): boolean {
  const providerType = useSettingsStore((s) => s.providerType)
  const imageGenProvider = useSettingsStore((s) => s.imageGenProvider)
  const imageGenModel = useSettingsStore((s) => s.imageGenModel)
  const extensionStatus = useExtensionStore((s) => s.status)
  const cacheVersion = useModelCacheVersion()

  return useMemo(() => {
    // Triggers for non-reactive inputs read by isImageGenAvailable().
    void providerType
    void imageGenProvider
    void imageGenModel
    void extensionStatus
    void cacheVersion
    try {
      return isImageGenAvailable()
    } catch {
      return false
    }
  }, [providerType, imageGenProvider, imageGenModel, cacheVersion, extensionStatus])
}

/**
 * Whether the image-generation UI entry should be shown: either the canonical
 * gate already passes, or at least one provider can be pinned as a dedicated
 * image provider — in that case the picker doubles as the setup entry point
 * (e.g. the chat model is a text-only provider and image generation is served
 * by a separate provider).
 */
export function useHasImageModels(): boolean {
  const gate = useImageGenGate()
  const { providerIds } = useImageProviderChoices()
  return gate || providerIds.length > 0
}

// ─── Component ───────────────────────────────────────────────────────────────

export function ImageGenDropdown({ compact = false }: { compact?: boolean }) {
  const t = useT()
  const imageGenModel = useSettingsStore((s) => s.imageGenModel)
  const providerType = useSettingsStore((s) => s.providerType) as string
  const imageGenProvider = useSettingsStore((s) => s.imageGenProvider) || ''
  const setImageGenModel = useSettingsStore((s) => s.setImageGenModel)
  const setImageGenProvider = useSettingsStore((s) => s.setImageGenProvider)
  const imageGenAspectRatio = useSettingsStore((s) => s.imageGenAspectRatio)
  const setImageGenAspectRatio = useSettingsStore((s) => s.setImageGenAspectRatio)
  const [open, setOpen] = useState(false)
  const [providerMenuOpen, setProviderMenuOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [manualModel, setManualModel] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const providerMenuRef = useRef<HTMLDivElement>(null)
  const providerTriggerRef = useRef<HTMLButtonElement>(null)

  const targetProvider = imageGenProvider || providerType
  const isCodexTarget = targetProvider === 'codex-oauth'
  const { providerIds, canFollowCurrent } = useImageProviderChoices()
  const allModels = useImageGenModelOptions(targetProvider, imageGenModel)
  const available = useImageGenGate()

  // Group by provider
  const grouped = useMemo(() => {
    const groups = new Map<string, ModelEntry[]>()
    for (const m of allModels) {
      const label = m.provider.charAt(0).toUpperCase() + m.provider.slice(1).replace(/-/g, ' ')
      if (!groups.has(label)) groups.set(label, [])
      groups.get(label)!.push(m)
    }
    return groups
  }, [allModels])

  // Filter by search
  const filtered = useMemo(() => {
    if (!search.trim()) return grouped
    const q = search.toLowerCase()
    const result = new Map<string, ModelEntry[]>()
    for (const [provider, models] of grouped) {
      const matched = models.filter(
        (m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)
      )
      if (matched.length > 0) result.set(provider, matched)
    }
    return result
  }, [grouped, search])

  const selectedModel = isCodexTarget ? CODEX_IMAGE_MODEL_ID : imageGenModel
  const currentDisplay = available
    ? displayModelId(selectedModel)
    : t('conversation.imageGen.providerLabel')

  /** Accessible name for the icon-only trigger — the model id alone is meaningless. */
  const triggerLabel = available
    ? `${t('conversation.imageGen.selectModel')}: ${currentDisplay} · ${imageGenAspectRatio || '1:1'}`
    : t('conversation.imageGen.providerLabel')

  // Focus search input on open
  useEffect(() => {
    if (open && !isCodexTarget) {
      setTimeout(() => searchRef.current?.focus(), 50)
    }
  }, [open, isCodexTarget])

  // Dismiss the provider menu when clicking elsewhere inside/outside the popover.
  useEffect(() => {
    if (!providerMenuOpen) return
    const handlePointerDown = (event: MouseEvent) => {
      if (!providerMenuRef.current?.contains(event.target as Node)) setProviderMenuOpen(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    return () => document.removeEventListener('mousedown', handlePointerDown)
  }, [providerMenuOpen])

  const handleSelectProvider = useCallback(
    (nextProvider: string) => {
      setProviderMenuOpen(false)
      setImageGenProvider(nextProvider)
      const nextTarget = nextProvider || providerType
      if (!nextTarget || nextTarget === 'codex-oauth') return
      const cached = getCachedModels(nextTarget, nextTarget) || getCachedModels(nextTarget)
      const registry = registryImageModels()
      const registryIds = new Set(registry.map((m) => m.id))
      const cachedImageModels = (cached ?? []).filter((m) => registryIds.has(m.id))
      if (imageGenModel && cachedImageModels.some((m) => m.id === imageGenModel)) return
      if (cachedImageModels.length > 0) {
        setImageGenModel(cachedImageModels[0]!.id)
        return
      }
      // OpenRouter's registry list is authoritative before its catalog cache
      // has ever been fetched.
      if (nextTarget === 'openrouter' && !cached && registry.length > 0) {
        setImageGenModel(registry[0]!.id)
      }
    },
    [imageGenModel, providerType, setImageGenModel, setImageGenProvider]
  )

  const handleSelectModel = useCallback(
    (id: string) => {
      if (!isCodexTarget) setImageGenModel(id)
      setSearch('')
    },
    [isCodexTarget, setImageGenModel]
  )

  const handleApplyManualModel = useCallback(() => {
    const modelId = manualModel.trim()
    if (!modelId || isCodexTarget) return
    // A manually entered id cannot be checked against the provider's cache, so
    // pin the target provider to avoid the legacy cache-hit requirement.
    if (!imageGenProvider && providerType) setImageGenProvider(providerType)
    setImageGenModel(modelId)
    setManualModel('')
    setSearch('')
  }, [
    imageGenProvider,
    isCodexTarget,
    manualModel,
    providerType,
    setImageGenModel,
    setImageGenProvider,
  ])

  const handleSelectRatio = useCallback(
    (value: string) => {
      setImageGenAspectRatio(value)
    },
    [setImageGenAspectRatio]
  )

  const hasTargetProvider = !!imageGenProvider || canFollowCurrent
  const selectedProviderLabel = imageGenProvider
    ? getProviderDisplayName(imageGenProvider)
    : canFollowCurrent
      ? t('conversation.imageGen.followCurrentProvider')
      : ''
  const followProviderLabel = providerType ? getProviderDisplayName(providerType) : ''

  const manualModelForm = isCodexTarget ? null : (
    <form
      className="flex items-center gap-1.5 border-t border-border/60 p-2"
      onSubmit={(e) => {
        e.preventDefault()
        handleApplyManualModel()
      }}
    >
      <input
        type="text"
        value={manualModel}
        onChange={(e) => setManualModel(e.target.value)}
        placeholder={t('conversation.imageGen.manualModelPlaceholder')}
        aria-label={t('conversation.imageGen.manualModelPlaceholder')}
        className="min-w-0 flex-1 rounded-md bg-muted px-2 py-1.5 text-[11px] text-foreground outline-none placeholder:text-muted-foreground"
      />
      <button
        type="submit"
        disabled={!manualModel.trim()}
        className="shrink-0 rounded-md bg-primary-600 px-2 py-1.5 text-[11px] font-medium text-white transition-colors hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {t('conversation.imageGen.manualModelApply')}
      </button>
    </form>
  )

  // Hide when image generation is unavailable and there is no provider to
  // configure either — after all hooks (Rules of Hooks).
  if (!available && providerIds.length === 0) return null

  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        setOpen(v)
        if (!v) {
          setProviderMenuOpen(false)
          setSearch('')
          setManualModel('')
        }
      }}
    >
      <PopoverTrigger asChild>
        {compact ? (
          <BrandButton
            iconButton
            variant="ghost"
            title={triggerLabel}
            aria-label={triggerLabel}
            className="h-7 w-7 shrink-0 p-0"
          >
            <Icon name="image" className="h-3.5 w-3.5 shrink-0" />
          </BrandButton>
        ) : (
          <BrandButton
            variant="outline"
            title={triggerLabel}
            aria-label={triggerLabel}
            className="h-8 max-w-[220px] justify-between gap-1.5 px-2.5 text-xs"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <Icon name="image" className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{currentDisplay}</span>
              <span className="shrink-0 text-muted-foreground">{imageGenAspectRatio || '1:1'}</span>
            </span>
            <Icon name="chevronDown" className="h-3.5 w-3.5 shrink-0" />
          </BrandButton>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0">
        {/* Image provider */}
        <div className="border-b border-border/60 p-2">
          <label
            htmlFor="image-gen-provider"
            className="text-tertiary mb-1 block px-1 text-[10px] font-medium uppercase tracking-wide"
          >
            {t('conversation.imageGen.providerLabel')}
          </label>
          <div ref={providerMenuRef} className="relative">
            <button
              id="image-gen-provider"
              ref={providerTriggerRef}
              type="button"
              role="combobox"
              aria-haspopup="listbox"
              aria-expanded={providerMenuOpen}
              aria-controls={providerMenuOpen ? 'image-gen-provider-listbox' : undefined}
              aria-label={t('conversation.imageGen.providerLabel')}
              onClick={() => setProviderMenuOpen((v) => !v)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  setProviderMenuOpen(true)
                } else if (e.key === 'Escape' && providerMenuOpen) {
                  e.preventDefault()
                  e.stopPropagation()
                  setProviderMenuOpen(false)
                }
              }}
              className={
                'flex w-full items-center justify-between gap-2 rounded-md border border-border/60 bg-background px-2 py-1.5 text-left text-xs outline-none transition-colors focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/30 ' +
                (providerMenuOpen ? 'border-primary/60' : 'hover:border-primary/40')
              }
            >
              <span
                className={
                  'min-w-0 truncate ' +
                  (selectedProviderLabel ? 'text-foreground' : 'text-tertiary')
                }
              >
                {selectedProviderLabel || t('conversation.imageGen.selectProviderPlaceholder')}
              </span>
              <Icon
                name="chevronDown"
                className={
                  'text-tertiary h-3.5 w-3.5 shrink-0 transition-transform ' +
                  (providerMenuOpen ? 'rotate-180' : '')
                }
              />
            </button>
            {providerMenuOpen && (
              <div
                id="image-gen-provider-listbox"
                role="listbox"
                aria-label={t('conversation.imageGen.providerLabel')}
                className="absolute left-0 right-0 z-30 mt-1 max-h-44 overflow-y-auto rounded-lg border border-border/80 bg-white p-1 shadow-md shadow-black/10 dark:bg-neutral-900"
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    e.stopPropagation()
                    setProviderMenuOpen(false)
                    providerTriggerRef.current?.focus()
                  }
                }}
              >
                {canFollowCurrent && (
                  <button
                    type="button"
                    role="option"
                    aria-selected={imageGenProvider === ''}
                    onClick={() => handleSelectProvider('')}
                    className={
                      'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary ' +
                      (imageGenProvider === ''
                        ? 'bg-primary/10 font-medium text-primary-800 dark:text-primary-200'
                        : 'text-secondary hover:bg-primary/10 hover:text-primary-800 dark:hover:text-primary-200')
                    }
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">
                        {t('conversation.imageGen.followCurrentProvider')}
                      </span>
                      {followProviderLabel && (
                        <span className="text-tertiary truncate text-[10px] font-normal">
                          {followProviderLabel}
                        </span>
                      )}
                    </span>
                    {imageGenProvider === '' && (
                      <Icon name="check" className="h-3.5 w-3.5 shrink-0 text-primary" />
                    )}
                  </button>
                )}
                {providerIds.map((id) => {
                  const selected = imageGenProvider === id
                  return (
                    <button
                      key={id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => handleSelectProvider(id)}
                      className={
                        'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary ' +
                        (selected
                          ? 'bg-primary/10 font-medium text-primary-800 dark:text-primary-200'
                          : 'text-secondary hover:bg-primary/10 hover:text-primary-800 dark:hover:text-primary-200')
                      }
                    >
                      <span className="truncate">{getProviderDisplayName(id)}</span>
                      {selected && (
                        <Icon name="check" className="h-3.5 w-3.5 shrink-0 text-primary" />
                      )}
                    </button>
                  )
                })}
                {!canFollowCurrent && providerIds.length === 0 && (
                  <div className="text-tertiary px-2 py-2 text-[11px]">
                    {t('conversation.imageGen.selectProviderPlaceholder')}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {!available ? (
          <>
            <div className="border-b border-border/60 p-2">
              <p className="text-tertiary px-1 text-[10px] leading-snug">
                {t('conversation.imageGen.configureHint')}
              </p>
            </div>
            {hasTargetProvider && manualModelForm}
          </>
        ) : isCodexTarget ? (
          /* Codex image model is fixed — no model picker */
          <div className="border-b border-border/60 p-2">
            <div className="text-tertiary mb-1 px-1 text-[10px] font-medium uppercase tracking-wide">
              {t('conversation.imageGen.selectModel')}
            </div>
            <div className="rounded-md bg-muted px-2 py-1.5 text-[11px]">
              <span className="truncate font-mono">{CODEX_IMAGE_MODEL_ID}</span>
            </div>
            <p className="text-tertiary mt-1.5 px-1 text-[10px] leading-snug">
              {t('conversation.imageGen.fixedCodexModelHint')}
            </p>
          </div>
        ) : (
          <>
            {/* Search */}
            <div className="border-b border-border/60 p-2">
              <div className="flex items-center gap-2 rounded-md bg-muted px-2 py-1.5">
                <Icon name="search" className="h-3.5 w-3.5 text-muted-foreground" />
                <input
                  ref={searchRef}
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('conversation.imageGen.searchPlaceholder')}
                  className="w-full bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
                />
              </div>
            </div>

            {/* Model list */}
            <div className="max-h-52 overflow-y-auto p-1.5">
              {Array.from(filtered.entries()).map(([provider, models]) => (
                <div key={provider}>
                  <div className="text-tertiary px-2 py-1 text-[10px] font-medium uppercase tracking-wide">
                    {provider}
                  </div>
                  {models.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => handleSelectModel(m.id)}
                      className={`flex w-full items-center rounded-md px-2 py-1.5 text-left text-[11px] transition-colors ${
                        selectedModel === m.id
                          ? 'bg-primary-50 font-medium text-primary-700 dark:bg-primary-100/30 dark:text-primary-700'
                          : 'text-secondary hover:bg-muted'
                      }`}
                    >
                      <span className="truncate font-mono">{m.id}</span>
                    </button>
                  ))}
                </div>
              ))}
              {filtered.size === 0 && (
                <div className="text-tertiary px-2 py-3 text-center text-xs">
                  {t('conversation.imageGen.noModelFound')}
                </div>
              )}
            </div>

            {/* Manual model id */}
            {manualModelForm}
          </>
        )}

        {/* Aspect ratio */}
        <div className="border-t border-border/60 p-2">
          <div className="text-tertiary mb-1 px-1 text-[10px] font-medium uppercase tracking-wide">
            {t('conversation.imageGen.aspectRatioLabel')}
          </div>
          <div className="grid grid-cols-4 gap-1">
            {RATIOS.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                onClick={() => handleSelectRatio(value)}
                className={`rounded-md px-1.5 py-1 text-[11px] font-semibold transition-colors ${
                  imageGenAspectRatio === value
                    ? 'bg-primary-50 text-primary-700 dark:bg-primary-100/30 dark:text-primary-700'
                    : 'text-secondary hover:bg-muted'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
