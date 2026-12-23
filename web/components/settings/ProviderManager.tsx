/**
 * ProviderManager - provider management panel
 *
 * Features:
 * - List every provider (builtin + custom), grouped
 * - Each provider expands for management: API key, model list
 * - Model list: dynamic /models fetch + hardcoded entries + manual additions
 * - Custom providers additionally support editing baseURL
 */

import { useState, useEffect, useCallback, useMemo } from 'react'
import { credentialRegistry } from '@/agent/providers/credential-state'
import {
  Eye,
  EyeOff,
  AlertTriangle,
  Check,
  ExternalLink,
  Plus,
  X,
  RefreshCw,
  ChevronDown,
  ChevronRight,
  Search,
  Loader2,
  CheckCircle2,
  XCircle,
  Copy,
  Puzzle,
} from 'lucide-react'
import { toast } from 'sonner'
import { useSettingsStore } from '@/store/settings.store'
import type { CustomProviderConfig } from '@/store/settings.store'
import { saveApiKey, loadApiKey, deleteApiKey } from '@/security/api-key-store'
import { track } from '@/lib/analytics'
import { analyticsConnectionName } from '@/lib/analytics/connection-name'
import {
  getProvidersByCategory,
  getModelsForProvider,
  getProviderConfig,
  isCustomProviderType,
} from '@/agent/providers/types'
import { supportsImageInput } from '@/agent/llm/pi-ai-model-resolver'
import {
  DEEPSEEK_PROVIDER_TYPE,
  fetchDeepSeekBalance,
  type DeepSeekBalanceResponse,
} from '@/agent/providers/deepseek-provider'
import type {
  LLMProviderType,
  ModelInfo,
  ProviderCatalogStatus,
  ProviderCategory,
} from '@/agent/providers/types'
import { useDynamicModels } from '@/agent/providers/use-dynamic-models'
import { canFetchModels } from '@/agent/providers/model-fetcher'
import {
  getCachedModels,
  getCachedModelsResult,
  getModelContextWindow,
  mergeModelLists,
} from '@/agent/providers/model-store'
import { getDefaultPinnedModels } from '@/agent/providers/default-models'
import { useT } from '@/i18n'
import { useI18nStore } from '@/i18n/store'
import { getNutstoreAIConsoleJumpURL, getNutstoreAIConsoleURL } from '@/lib/jianguoyun-ai-console'
import { buildAuthorizationUrl } from '@/agent/providers/llm-gateway-auth'
import {
  BrandInput,
  BrandButton,
  BrandDialog,
  BrandDialogContent,
  BrandDialogHeader,
  BrandDialogBody,
  BrandDialogFooter,
  BrandDialogTitle,
  BrandDialogClose,
} from '@creatorweave/ui'
import {
  LLM_GATEWAY_PROVIDER_TYPE,
  getLLMGatewayBaseURL,
  getLLMGatewayClientId,
  isLLMGatewayConfigured,
  submitMonthlyClaim,
  type RateLimitsResponse,
  type MonthlyClaimResponse,
} from '@/agent/providers/llm-gateway-provider'
import {
  getGatewayRateLimits,
  invalidateGatewayRateLimits,
} from '@/agent/providers/gateway-rate-limits-cache'
import {
  performDeviceCodeFlow,
  persistDeviceLoginTokens,
  logoutGateway as logoutGatewayAuth,
  getValidAccessToken,
  getGatewayAuthSessionGeneration,
  hasStoredTokens,
  hasStoredSession,
  LLM_GATEWAY_REFRESH_TOKEN_KEY_ID,
} from '@/agent/providers/llm-gateway-auth'
import { withGatewayCredentialLock } from '@/agent/providers/gateway-credential-lock'
import { applyGatewayLoginTokens, MODEL_DISCOVERY_TIMEOUT_MS } from '@/lib/gateway-login'
import type {
  AuthState,
  CreditPackage,
  GatewayMonthlyClaim,
} from '@/agent/providers/llm-gateway-auth'

// =============================================================================
// Constants
// =============================================================================

// Category order is locale-aware: Chinese users see Chinese providers
// first (the default for this product), non-Chinese users see international
// providers first. Custom providers stay on top in both orders (they are
// user-created and thus most relevant).
function categoryOrderForLocale(locale: string): ProviderCategory[] {
  return /^zh/i.test(locale)
    ? ['custom', 'chinese', 'international']
    : ['custom', 'international', 'chinese']
}

/**
 * Map provider types with a Chinese-brand display name to their i18n key.
 * zh-CN keeps the original Chinese brand; other locales use the company's
 * pinyin/English brand — NOT the separate international services (e.g.
 * Zhipu's overseas arm "Z.ai" is a different service from open.bigmodel.cn,
 * so showing "Z.ai" here would mislead users into registering there).
 */
const PROVIDER_NAME_I18N_KEYS: Partial<Record<LLMProviderType, string>> = {
  glm: 'settings.providerNames.glm',
  'glm-coding': 'settings.providerNames.glmCoding',
  'minimax-cn': 'settings.providerNames.minimaxChina',
  qwen: 'settings.providerNames.qwen',
  'volcengine-coding': 'settings.providerNames.volcengineCoding',
  'opencode-go': 'settings.providerNames.opencodeGo',
}

/** Resolve a provider display name; falls back to the static meta name. */
function localizedProviderName(
  t: (key: string) => string,
  type: LLMProviderType,
  fallback: string
): string {
  const key = PROVIDER_NAME_I18N_KEYS[type]
  if (!key) return fallback
  const translated = t(key)
  return translated !== key ? translated : fallback
}

// =============================================================================
// ProviderCard - card for a single provider
// =============================================================================

interface ProviderCardProps {
  providerType: LLMProviderType
  displayName: string
  website?: string
  /** The provider only works through the browser extension's network bridge. */
  requiresExtension?: boolean
  isCustom: boolean
  customProvider?: CustomProviderConfig
  isExpanded: boolean
  onToggle: () => void
}

export function ProviderCard({
  providerType,
  displayName,
  website,
  requiresExtension,
  isCustom,
  customProvider,
  isExpanded,
  onToggle,
}: ProviderCardProps) {
  const t = useT()
  const {
    customProviders,
    updateCustomProvider,
    removeCustomProvider,
    addCustomProviderModel,
    setCustomProviderApiMode,
    pinnedModelsByProvider,
    pinModel,
    unpinModel,
    removePinnedModels,
    markPinnedModelsSeen,
    getStalePinnedModels,
    triggerProviderRefresh,
  } = useSettingsStore()

  const providerKey = providerType
  const supportsModelRefresh = canFetchModels(providerType)
  const config = getProviderConfig(providerType)
  const baseUrl = isCustom ? customProvider?.baseUrl || '' : config?.baseURL || ''

  // API Key state
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [saved, setSaved] = useState(false)
  const [hasKey, setHasKey] = useState(false)

  // Dynamic models
  const {
    models: dynamicModels,
    source: modelsSource,
    loading: modelsLoading,
    error: modelsError,
    refresh: refreshModels,
  } = useDynamicModels(providerType, providerKey)

  // Balance query state (DeepSeek only)
  const [balanceLoading, setBalanceLoading] = useState(false)
  const [balanceResult, setBalanceResult] = useState<DeepSeekBalanceResponse | null>(null)
  const [balanceError, setBalanceError] = useState<string | null>(null)
  const isDeepSeek = providerType === DEEPSEEK_PROVIDER_TYPE

  // DeepSeek: auto-fetch balance after saving a key (covers the initial save
  // flow) and when the card is expanded and we have a key but no result yet.
  useEffect(() => {
    if (!isDeepSeek || !hasKey || !isExpanded) return
    if (balanceLoading || balanceResult || balanceError) return
    void handleRefreshBalance()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDeepSeek, hasKey, isExpanded, balanceLoading, balanceResult, balanceError])

  const handleRefreshBalance = useCallback(async () => {
    if (!hasKey && !apiKey.trim()) {
      setBalanceError(t('settings.deepseekBalance.queryFailed'))
      return
    }
    const trimmedKey = apiKey.trim() || (await loadApiKey(providerKey).catch(() => null)) || ''
    if (!trimmedKey) {
      setBalanceError(t('settings.deepseekBalance.queryFailed'))
      return
    }
    setBalanceLoading(true)
    setBalanceError(null)
    try {
      const url = isCustom ? customProvider?.baseUrl || '' : config?.baseURL || ''
      const result = await fetchDeepSeekBalance(trimmedKey, url || undefined)
      setBalanceResult(result)
    } catch (e) {
      setBalanceError((e as Error).message || t('settings.deepseekBalance.queryFailed'))
    } finally {
      setBalanceLoading(false)
    }
  }, [hasKey, apiKey, providerKey, isCustom, customProvider, config, t])

  // Model management state
  const [addingModel, setAddingModel] = useState(false)
  const [newModelDraft, setNewModelDraft] = useState('')
  const [deletingProviderId, setDeletingProviderId] = useState<string | null>(null)
  const [isEditing, setIsEditing] = useState(false)
  const [editName, setEditName] = useState('')
  const [editBaseUrl, setEditBaseUrl] = useState('')

  // Add model dialog state
  const [showAddModelDialog, setShowAddModelDialog] = useState(false)
  const [addModelSearch, setAddModelSearch] = useState('')

  // Merge model lists: dynamic (API) + static skeleton + custom provider models.
  // Precedence rules live in mergeModelLists (unit-tested).
  const allModels = useMemo<ModelInfo[]>(
    () =>
      mergeModelLists(providerType, dynamicModels, {
        isCustom,
        customModelIds: isCustom ? customProvider?.models : undefined,
      }),
    [isCustom, customProvider, providerType, dynamicModels]
  )

  // Record confirmed pins against the merged list (dynamic fetch + static +
  // custom provider entries). This is what powers stale detection: a pin
  // seen here at least once, then missing from a later list, gets flagged.
  useEffect(() => {
    if (allModels.length === 0) return
    markPinnedModelsSeen(
      providerType,
      allModels.map((m) => m.id)
    )
  }, [allModels, markPinnedModelsSeen, providerType])

  // Catalog status for THIS card's merged list:
  // - 'ready'  — the merged list has content (or the provider is
  //              user-configured / static-only) and nothing invalidated it.
  // - 'failed' — the /models fetch FAILED on a fetched catalog: the list is
  //              unknown, so nothing may be flagged stale and the selection
  //              must not change.
  // - 'empty'  — authoritative empty: the catalog is genuinely empty (only
  //              reachable for a provider whose list is user-configured or
  //              that positively reported an empty catalog).
  const catalogStatus: 'ready' | 'empty' | 'failed' = useMemo(() => {
    // A FAILED /models fetch takes precedence over a non-empty merged list
    // (Sourcery round 6, 🟠 "Dynamic models appear delisted"): when the
    // refresh errors, the list is the static fallback + whatever dynamic
    // data the session last captured — dynamic-only models are missing from
    // it without proof of delisting, so the catalog is UNKNOWN ('failed',
    // nothing may be flagged stale) rather than a self-evidently 'ready'
    // authoritative list.
    //
    // EXCEPTION — custom providers (Sourcery round 6, "Configured empty
    // catalogs look unknown"): their model list is USER-CONFIGURED, never
    // fetched, so a dynamic /models error carries no catalog information
    // for them at all. The settings store classifies the same provider by
    // the configured list alone (cp.models.length > 0 ? 'ready' : 'empty');
    // this card must match, or the card shows stale badges for pins the
    // reconciliation loop legitimately removed.
    //
    // NEVER-OBSERVED refresh (Sourcery round 9, "Unloaded catalog flags pin
    // stale"): a refresh-capable provider whose /models refresh has never
    // completed has no recorded result either way. The static fallback list
    // is then NOT a positive report — the same unobserved catalog is
    // classified 'failed' (unknown) by getAvailableProviders, so this card
    // must agree or a dynamic-only pin would be flagged stale here while
    // the reconciliation sweep correctly skips it. A failed refresh below
    // is the same unknown; the negative-cache retry re-observes it shortly.
    if (modelsError && !isCustom) return 'failed'
    if (supportsModelRefresh && !isCustom) {
      const observed = getCachedModelsResult(providerType, providerKey) !== null
      if (!observed) return 'failed'
    }
    if (allModels.length > 0) return 'ready'
    // No models and no error — or a custom provider regardless of refresh
    // errors: the catalog is the user-configured (authoritative) list.
    // An empty configured list is an authoritative 'empty', not unknown.
    return 'empty'
  }, [allModels.length, modelsError, isCustom, supportsModelRefresh, providerType, providerKey])

  // Pinned models for this provider (resolved to ModelInfo for display)
  const pinnedModels = useMemo(() => {
    const pinnedIds = pinnedModelsByProvider[providerType] || []
    // A FAILED catalog is unknown → never flag. An authoritative empty
    // catalog DOES flag: the provider positively reported it serves nothing.
    const staleIds = new Set(
      getStalePinnedModels(
        providerType,
        allModels.map((m) => m.id),
        catalogStatus
      )
    )
    return pinnedIds
      .map((id) => {
        const found = allModels.find((m) => m.id === id)
        // Fallback: resolve contextWindow via the full lookup chain
        // (dynamic cache → OpenRouter snapshot → static registry → default).
        // This ensures pinned models always show accurate context info
        // even when they're not in the current dynamic/static model list.
        return (
          found || {
            id,
            name: id,
            capabilities: [] as const,
            contextWindow: getModelContextWindow(providerType, id),
          }
        )
      })
      .map((m) => ({ ...m, stale: staleIds.has(m.id) }))
  }, [pinnedModelsByProvider, providerType, allModels, getStalePinnedModels, catalogStatus])

  // Filtered models for the "add model" dialog (all - pinned)
  const filteredModels = useMemo(() => {
    const pinnedIds = new Set(pinnedModelsByProvider[providerType] || [])
    const remaining = allModels.filter((m) => !pinnedIds.has(m.id))
    if (!addModelSearch.trim()) return remaining
    const q = addModelSearch.toLowerCase()
    return remaining.filter(
      (m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)
    )
  }, [allModels, pinnedModelsByProvider, providerType, addModelSearch])

  // Enrich filtered models with vision capability (from OpenRouter snapshot).
  // Mirrors the eye-icon pattern in ModelQuickSwitch so users can see at
  // a glance which models accept image input.  supportsImageInput is a sync
  // snapshot lookup that never throws.
  const filteredModelsWithVision = useMemo(() => {
    return filteredModels.map((m) => ({ ...m, hasVision: supportsImageInput(m.id, providerType) }))
  }, [filteredModels, providerType])

  // Load API Key (always check on mount; reload when expanded for freshness).
  // Errors are surfaced to the user instead of silently swallowed — when
  // loadApiKey returns null due to a DB init failure, users previously saw
  // "no key configured" and assumed their saved key had vanished.
  useEffect(() => {
    let cancelled = false
    loadApiKey(providerKey)
      .then((key) => {
        if (cancelled) return
        setApiKey(key || '')
        setHasKey(!!key)
      })
      .catch((error) => {
        if (cancelled) return
        console.error('[ProviderManager] Failed to load API key:', error)
        toast.error(t('settings.toast.apiKeyLoadFailed'))
        setHasKey(false)
      })
    return () => {
      cancelled = true
    }
  }, [providerKey, isExpanded, t])

  // Populate edit form
  useEffect(() => {
    if (isEditing && customProvider) {
      setEditName(customProvider.name)
      setEditBaseUrl(customProvider.baseUrl)
    }
  }, [isEditing, customProvider])

  // Remove all stale pinned models for this provider ("clean up delisted" button).
  const handleClearStalePinned = useCallback(() => {
    const staleIds = getStalePinnedModels(
      providerType,
      allModels.map((m) => m.id),
      catalogStatus
    )
    if (staleIds.length === 0) return
    const removed = removePinnedModels(providerType, staleIds)
    if (removed.length > 0) {
      toast.success(t('settings.pinnedModels.staleRemoved', { count: removed.length }))
    }
  }, [getStalePinnedModels, removePinnedModels, providerType, allModels, t, catalogStatus])

  const clearApiKey = useCallback(async () => {
    await deleteApiKey(providerKey)
    setApiKey('')
    setHasKey(false)
    setSaved(false)
    setShowKey(false)
    credentialRegistry.commit(providerKey, { kind: 'unknown' })

    // Update global hasApiKey state if this is the active provider
    const activeConfig = useSettingsStore.getState().getEffectiveProviderConfig()
    if (activeConfig && activeConfig.apiKeyProviderKey === providerKey) {
      useSettingsStore.getState().setHasApiKey(false)
    }

    triggerProviderRefresh()
    toast.success(t('settings.toast.apiKeyCleared'))
  }, [providerKey, triggerProviderRefresh, t])

  const handleSaveKey = useCallback(async () => {
    const trimmedKey = apiKey.trim()
    if (!trimmedKey) {
      // Custom providers (Ollama, LM Studio, …) may run keyless — an empty
      // input just clears the stored key without forcing the user to enter one.
      await clearApiKey()
      return
    }
    await saveApiKey(providerKey, trimmedKey)
    // "确认用户选择的 AI 连接配置生效": for a catalogue provider (glm, 火山方舟, …)
    // or a user-added custom one, the API key IS the connection — saving it is
    // the success moment. 坚果云 AI reports from its login commit instead, and
    // codex-oauth from the extension's authorization poll.
    track('eo2weave_ai_connect_success', {
      connection_name: analyticsConnectionName(providerType),
    })
    setHasKey(true)
    setSaved(true)
    credentialRegistry.commit(providerKey, { kind: 'unknown' })
    // Update global hasApiKey state if this is the active provider
    const activeConfig = useSettingsStore.getState().getEffectiveProviderConfig()
    if (activeConfig && activeConfig.apiKeyProviderKey === providerKey) {
      useSettingsStore.getState().setHasApiKey(true)
    }

    // Auto-refresh model list after saving API key so users don't need a manual refresh click.
    const url = isCustom ? customProvider?.baseUrl || '' : config?.baseURL || ''
    await refreshModels(trimmedKey, url)

    // Seed default pinned models on first save: providers curated in
    // default-models.ts get their value pick auto-pinned so the top-bar
    // switcher works immediately. Only when the user has NEVER pinned for
    // this provider. The curated list is always intersected with a catalog —
    // the freshly fetched one when available, otherwise the static list — so
    // a not-yet-served default is skipped instead of becoming a stale pin.
    if (
      !isCustom &&
      (useSettingsStore.getState().pinnedModelsByProvider[providerKey]?.length ?? 0) === 0
    ) {
      const cached = getCachedModels(providerType, providerKey)
      const availableIds =
        cached && cached.length > 0
          ? cached.map((m) => m.id)
          : getModelsForProvider(providerType).map((m) => m.id)
      const defaults = getDefaultPinnedModels(providerKey, availableIds)
      if (defaults.length > 0) {
        useSettingsStore.getState().setPinnedModels(providerKey, defaults)
        // Record them as seen so a later catalog change can flag stale pins.
        useSettingsStore.getState().markPinnedModelsSeen(providerKey, defaults)
      }
    }

    // For custom providers, sync fetched dynamic models into persisted customProvider.models.
    if (isCustom && customProvider) {
      const cached = getCachedModels(providerType, providerKey)
      if (cached && cached.length > 0) {
        for (const model of cached) {
          if (!customProvider.models.includes(model.id)) {
            addCustomProviderModel(customProvider.id, model.id)
          }
        }
      }
    }

    // Notify top-bar model switcher and settings panel to refresh their provider lists
    triggerProviderRefresh()

    setTimeout(() => setSaved(false), 2000)
  }, [
    apiKey,
    clearApiKey,
    providerKey,
    isCustom,
    customProvider,
    config,
    refreshModels,
    providerType,
    addCustomProviderModel,
    triggerProviderRefresh,
  ])

  const handleRefreshModels = useCallback(async () => {
    let key: string | null
    try {
      key = await loadApiKey(providerKey)
    } catch (error) {
      console.error('[ProviderManager] Failed to load API key for refresh:', error)
      toast.error(t('settings.toast.apiKeyLoadFailed'))
      return
    }
    if (!key && !isCustom) {
      toast.error(t('settings.toast.apiKeyRequired'))
      return
    }
    // Also refresh the OpenRouter snapshot (pricing / context / input
    // modalities). Vision badges and context labels in the UI read from this
    // snapshot — without this, a newly released model (e.g. gpt-6-sol/luna)
    // stays "unknown" until the next app boot's throttled auto-refresh.
    void import('@/agent/providers/openrouter-pricing').then(({ refreshOpenRouterModelsNow }) =>
      refreshOpenRouterModelsNow()
    )
    const url = isCustom ? customProvider?.baseUrl || '' : config?.baseURL || ''
    await refreshModels(key || undefined, url)

    // For custom providers, sync fetched models to customProvider.models
    if (isCustom && customProvider) {
      const cached = getCachedModels(providerType, providerKey)
      if (cached && cached.length > 0) {
        let added = 0
        for (const model of cached) {
          if (!customProvider.models.includes(model.id)) {
            addCustomProviderModel(customProvider.id, model.id)
            added++
          }
        }
        if (added > 0) {
          toast.success(t('settings.toast.modelsRefreshed'))
        } else {
          toast.success(t('settings.toast.modelsRefreshed'))
        }
      }
    } else if (modelsSource === 'dynamic') {
      toast.success(t('settings.toast.modelsRefreshed'))
    }
  }, [
    providerKey,
    isCustom,
    customProvider,
    config,
    refreshModels,
    modelsSource,
    t,
    providerType,
    addCustomProviderModel,
  ])

  const handleSaveCustom = useCallback(() => {
    if (!customProvider) return
    const ok = updateCustomProvider(customProvider.id, {
      name: editName,
      baseUrl: editBaseUrl,
    })
    if (!ok) {
      toast.error(t('settings.toast.invalidProviderInfo'))
      return
    }
    setIsEditing(false)
    toast.success(t('settings.toast.customProviderUpdated'))
  }, [customProvider, editName, editBaseUrl, updateCustomProvider, t])

  return (
    <div className="overflow-hidden rounded-lg border border-border/60">
      {/* Header */}
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center justify-between px-3.5 py-2.5 text-left transition-colors hover:bg-muted/30"
      >
        <div className="flex items-center gap-2">
          {isExpanded ? (
            <ChevronDown className="text-tertiary h-4 w-4" />
          ) : (
            <ChevronRight className="text-tertiary h-4 w-4" />
          )}
          <div
            className="h-2 w-2 shrink-0 rounded-full"
            style={{
              background: hasKey ? 'var(--brand,#0d9488)' : 'var(--border,#2a2a2a)',
              boxShadow: hasKey ? '0 0 6px var(--brand,#0d9488)' : 'none',
            }}
          />
          <span className="text-[13px] font-semibold text-secondary">{displayName}</span>
          {requiresExtension && (
            <span
              title={t('settings.requiresExtensionHint')}
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-500"
            >
              <Puzzle className="h-3 w-3" />
              {t('settings.requiresExtension')}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {hasKey ? (
            <span className="bg-[var(--brand,#0d9488)]/10 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium text-[var(--brand,#0d9488)]">
              ✓ Key
            </span>
          ) : (
            <span className="text-tertiary/60 text-[10px]">—</span>
          )}
          {website && (
            <a
              href={website}
              target="_blank"
              rel="noopener noreferrer"
              className="text-tertiary hover:text-primary"
              onClick={(e) => e.stopPropagation()}
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      </button>

      {/* Expanded Content */}
      {isExpanded && (
        <div className="space-y-4 border-t border-border/60 px-3.5 py-3">
          {/* Base URL (read-only for built-in) */}
          <div>
            <p className="text-[11px] font-medium text-secondary">
              {t('settings.customBaseUrl.label')}
            </p>
            <p className="text-tertiary mt-0.5 break-all font-mono text-[11px]">
              {baseUrl || t('settings.notConfigured')}
            </p>
          </div>

          {requiresExtension && (
            <p className="flex items-start gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-amber-600 dark:text-amber-400">
              <Puzzle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {t('settings.requiresExtensionHint')}
            </p>
          )}

          {/* API Mode indicator for custom providers (non-edit mode) */}
          {isCustom && customProvider && !isEditing && (
            <div>
              <p className="text-[11px] font-medium text-secondary">
                {t('settings.apiMode.label')}
              </p>
              <p className="text-tertiary mt-0.5 text-[11px]">
                {(customProvider.apiMode || 'chat-completions') === 'chat-completions'
                  ? 'Chat Completions (/chat/completions)'
                  : 'Responses API (/responses)'}
              </p>
            </div>
          )}

          {/* Custom Provider Edit (only for custom) */}
          {isCustom && customProvider && (
            <div>
              {isEditing ? (
                <div
                  className="space-y-2.5 rounded-md border border-[var(--brand-border,rgba(13,148,136,0.25))] p-3"
                  style={{ background: 'var(--brand-bg, rgba(13,148,136,0.04))' }}
                >
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-secondary">
                      {t('settings.modelManagement.providerName')}
                    </label>
                    <BrandInput
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="h-9 text-[13px]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-secondary">
                      {t('settings.customBaseUrl.label')}
                    </label>
                    <BrandInput
                      value={editBaseUrl}
                      onChange={(e) => setEditBaseUrl(e.target.value)}
                      className="h-9 font-mono text-[12px]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-secondary">
                      {t('settings.apiMode.label')}
                    </label>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className={`flex-1 rounded-md px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                          (customProvider.apiMode || 'chat-completions') === 'chat-completions'
                            ? 'text-white'
                            : 'text-tertiary border border-border hover:bg-muted'
                        }`}
                        style={
                          (customProvider.apiMode || 'chat-completions') === 'chat-completions'
                            ? { background: 'var(--brand, #0d9488)' }
                            : undefined
                        }
                        onClick={() =>
                          setCustomProviderApiMode(customProvider.id, 'chat-completions')
                        }
                      >
                        Chat Completions
                      </button>
                      <button
                        type="button"
                        className={`flex-1 rounded-md px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                          customProvider.apiMode === 'responses'
                            ? 'text-white'
                            : 'text-tertiary border border-border hover:bg-muted'
                        }`}
                        style={
                          customProvider.apiMode === 'responses'
                            ? { background: 'var(--brand, #0d9488)' }
                            : undefined
                        }
                        onClick={() => setCustomProviderApiMode(customProvider.id, 'responses')}
                      >
                        Responses API
                      </button>
                    </div>
                    <p className="text-tertiary mt-1 text-[10px]">{t('settings.apiMode.hint')}</p>
                  </div>
                  <div className="flex justify-end gap-2 pt-1">
                    <BrandButton
                      variant="outline"
                      className="h-8 text-[12px]"
                      onClick={() => setIsEditing(false)}
                    >
                      {t('settings.modelManagement.cancel')}
                    </BrandButton>
                    <button
                      type="button"
                      className="inline-flex h-8 items-center justify-center rounded-md px-3 text-[12px] font-medium text-white transition-colors"
                      style={{ background: 'var(--brand, #0d9488)' }}
                      onClick={handleSaveCustom}
                    >
                      {t('settings.modelManagement.save')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mb-2 flex gap-1">
                  <button
                    type="button"
                    className="text-tertiary inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] transition-colors hover:bg-muted hover:text-primary"
                    onClick={() => setIsEditing(true)}
                  >
                    ✏️ {t('settings.modelManagement.editProvider')}
                  </button>
                  <button
                    type="button"
                    className="text-tertiary inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] transition-colors hover:bg-[rgba(239,68,68,0.08)] hover:text-[#ef4444]"
                    onClick={() => setDeletingProviderId(customProvider.id)}
                  >
                    🗑 {t('settings.modelManagement.deleteProvider')}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* API Key */}
          <div className="space-y-1.5">
            <label className="text-[12px] font-medium text-secondary">
              {t('settings.apiKey')}
              {isCustom && (
                <span className="text-tertiary ml-1 font-normal">({t('settings.optional')})</span>
              )}
            </label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <input
                  type="text"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={t('settings.apiKeyPlaceholder')}
                  className="flex w-full rounded-lg border border-neutral-200 bg-transparent px-3 py-2 pr-16 text-[12px] focus-visible:border-primary-600 focus-visible:outline-none dark:border-border"
                  style={{ WebkitTextSecurity: showKey ? 'none' : 'disc' } as React.CSSProperties}
                  autoComplete="off"
                  data-form-type="other"
                  data-lpignore="true"
                />
                <div className="absolute right-3 top-1/2 flex -translate-y-1/2 items-center gap-1">
                  {(hasKey || apiKey.trim()) && (
                    <button
                      type="button"
                      onClick={clearApiKey}
                      className="text-tertiary hover:text-primary"
                      aria-label={t('common.clear')}
                      title={t('common.clear')}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowKey(!showKey)}
                    className="text-tertiary hover:text-primary"
                    aria-label={showKey ? t('settings.hideApiKey') : t('settings.showApiKey')}
                    title={showKey ? t('settings.hideApiKey') : t('settings.showApiKey')}
                  >
                    {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>
              <BrandButton variant="primary" className="h-9 text-[12px]" onClick={handleSaveKey}>
                {saved ? <Check className="h-4 w-4" /> : t('settings.save')}
              </BrandButton>
            </div>
            {providerType === 'opencode-go' && website && (
              <a
                href={website}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
              >
                {t('settings.getApiKey')}
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
            {isCustom && (
              <p className="text-tertiary text-[10px] leading-relaxed">
                {t('settings.apiKeyOptionalHint')}
              </p>
            )}
          </div>

          {/* Account Balance (DeepSeek only) */}
          {isDeepSeek && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[12px] font-medium text-secondary">
                  {t('settings.deepseekBalance.title')}
                </label>
                <button
                  type="button"
                  onClick={handleRefreshBalance}
                  disabled={balanceLoading}
                  className="text-tertiary hover:text-primary disabled:opacity-50"
                  title={t('settings.deepseekBalance.refresh')}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${balanceLoading ? 'animate-spin' : ''}`} />
                </button>
              </div>

              {balanceLoading && (
                <p className="text-tertiary text-[11px]">
                  {t('settings.deepseekBalance.refreshing')}
                </p>
              )}

              {!balanceLoading && balanceError && (
                <p className="break-all text-[11px] text-red-500">{balanceError}</p>
              )}

              {!balanceLoading && balanceResult && !balanceError && (
                <div className="space-y-1.5 rounded-md border border-border/60 bg-muted/20 p-2.5">
                  {balanceResult.is_available === false && (
                    <p className="text-[11px] text-amber-500">
                      {t('settings.deepseekBalance.unavailable')}
                    </p>
                  )}
                  {balanceResult.balance_infos.length === 0 ? (
                    <p className="text-tertiary text-[11px]">
                      {t('settings.deepseekBalance.empty')}
                    </p>
                  ) : (
                    balanceResult.balance_infos.map((info) => (
                      <div key={info.currency} className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-medium text-secondary">
                            {t('settings.deepseekBalance.total', { currency: info.currency })}
                          </span>
                          <span className="font-mono font-semibold text-primary">
                            {info.total_balance}
                          </span>
                        </div>
                        <div className="text-tertiary flex items-center justify-between text-[10px]">
                          <span>{t('settings.deepseekBalance.granted')}</span>
                          <span className="font-mono">{info.granted_balance}</span>
                        </div>
                        <div className="text-tertiary flex items-center justify-between text-[10px]">
                          <span>{t('settings.deepseekBalance.toppedUp')}</span>
                          <span className="font-mono">{info.topped_up_balance}</span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {!balanceLoading && !balanceResult && !balanceError && (
                <p className="text-tertiary/60 text-[11px]">{t('settings.deepseekBalance.hint')}</p>
              )}
            </div>
          )}

          {/* My Models (pinned) — works for both built-in and custom providers */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-[12px] font-medium text-secondary">
                {t('settings.pinnedModels.title')}
              </label>
              <div className="flex items-center gap-2">
                <span className="text-tertiary text-[10px] font-medium">
                  {t('settings.pinnedModels.count', { count: pinnedModels.length })}
                </span>
                {supportsModelRefresh && (
                  <button
                    type="button"
                    onClick={handleRefreshModels}
                    disabled={modelsLoading}
                    className="text-tertiary hover:text-primary disabled:opacity-50"
                    title={t('settings.modelSelection.refreshModels')}
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${modelsLoading ? 'animate-spin' : ''}`} />
                  </button>
                )}
              </div>
            </div>

            {/* Pinned model tags */}
            {pinnedModels.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {pinnedModels.map((model) => (
                  <span
                    key={model.id}
                    title={model.stale ? t('settings.pinnedModels.staleTooltip') : undefined}
                    className={
                      model.stale
                        ? 'group inline-flex cursor-default items-center gap-1 rounded-full border border-dashed border-amber-500/50 bg-amber-500/10 px-2 py-[3px] text-[11px] text-amber-500 transition-colors'
                        : 'text-[var(--brand-light,#14b8a6)]/80 group inline-flex cursor-default items-center gap-1 rounded-full border border-[var(--brand-border,rgba(13,148,136,0.12))] bg-[var(--brand-bg,rgba(13,148,136,0.05))] px-2 py-[3px] text-[11px] transition-colors'
                    }
                  >
                    {model.stale ? <AlertTriangle className="h-3 w-3 shrink-0" /> : null}
                    {model.name}
                    <span className="text-tertiary text-[9px]">
                      {model.contextWindow != null && model.contextWindow >= 1000000
                        ? `${(model.contextWindow / 1000000).toFixed(0)}M`
                        : model.contextWindow != null && model.contextWindow >= 1000
                          ? `${(model.contextWindow / 1000).toFixed(0)}K`
                          : ''}
                    </span>
                    <button
                      type="button"
                      className="text-tertiary invisible hover:text-[#ef4444] group-hover:visible"
                      onClick={() => unpinModel(providerType, model.id)}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
                {pinnedModels.some((m) => m.stale) ? (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded-full border border-amber-500/50 px-2 py-[3px] text-[11px] font-medium text-amber-500 transition-colors hover:bg-amber-500/10"
                    onClick={handleClearStalePinned}
                  >
                    <X className="h-3 w-3" />
                    {t('settings.pinnedModels.clearStale', {
                      count: pinnedModels.filter((m) => m.stale).length,
                    })}
                  </button>
                ) : null}
              </div>
            ) : (
              <p className="text-tertiary/60 text-[11px]">{t('settings.pinnedModels.empty')}</p>
            )}

            {/* Add model button + manual input */}
            <div className="flex flex-wrap items-center gap-1.5">
              {hasKey && (
                <button
                  type="button"
                  className="text-tertiary inline-flex items-center gap-1 rounded-full border border-dashed border-[var(--border,#2a2a2a)] px-2 py-[3px] text-[11px] transition-colors hover:border-[var(--brand-border,rgba(13,148,136,0.25))] hover:bg-[var(--brand-bg,rgba(13,148,136,0.06))] hover:text-[var(--brand-light,#14b8a6)]"
                  onClick={() => {
                    setShowAddModelDialog(true)
                    setAddModelSearch('')
                  }}
                >
                  <Plus className="h-3 w-3" />
                  {t('settings.pinnedModels.addFromApi')}
                </button>
              )}
              <button
                type="button"
                className="text-tertiary inline-flex items-center gap-1 rounded-full border border-dashed border-[var(--border,#2a2a2a)] px-2 py-[3px] text-[11px] transition-colors hover:border-[var(--brand-border,rgba(13,148,136,0.25))] hover:bg-[var(--brand-bg,rgba(13,148,136,0.06))] hover:text-[var(--brand-light,#14b8a6)]"
                onClick={() => {
                  setAddingModel(!addingModel)
                  setNewModelDraft('')
                }}
              >
                <Plus className="h-3 w-3" />
                {t('settings.pinnedModels.addManual')}
              </button>
            </div>

            {/* Manual model input */}
            {addingModel && (
              <div className="flex gap-1.5 duration-150 animate-in fade-in slide-in-from-top-1">
                <BrandInput
                  value={newModelDraft}
                  onChange={(e) => setNewModelDraft(e.target.value)}
                  placeholder={t('settings.modelManagement.newModelName')}
                  className="h-8 flex-1 text-[12px]"
                  autoFocus
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && newModelDraft.trim()) {
                      pinModel(providerType, newModelDraft.trim())
                      if (isCustom && customProvider) {
                        addCustomProviderModel(customProvider.id, newModelDraft.trim())
                      }
                      setNewModelDraft('')
                      setAddingModel(false)
                    }
                    if (e.key === 'Escape') setAddingModel(false)
                  }}
                />
                <BrandButton
                  variant="outline"
                  className="h-8 px-2 text-[11px]"
                  onClick={() => setAddingModel(false)}
                >
                  {t('settings.modelManagement.cancel')}
                </BrandButton>
                <button
                  type="button"
                  className="inline-flex h-8 items-center gap-1 rounded-md px-2.5 text-[11px] font-medium text-white"
                  style={{ background: 'var(--brand, #0d9488)' }}
                  onClick={() => {
                    const trimmed = newModelDraft.trim()
                    if (!trimmed) return
                    pinModel(providerType, trimmed)
                    if (isCustom && customProvider) {
                      addCustomProviderModel(customProvider.id, trimmed)
                    }
                    setNewModelDraft('')
                    setAddingModel(false)
                  }}
                >
                  {t('settings.modelManagement.addModel')}
                </button>
              </div>
            )}
          </div>

          {/* Add Model from API Dialog */}
          <BrandDialog open={showAddModelDialog} onOpenChange={setShowAddModelDialog}>
            <BrandDialogContent className="!flex !max-h-[70vh] !w-[420px] !max-w-[420px] !flex-col !p-0">
              <BrandDialogHeader>
                <BrandDialogTitle className="!text-[13px]">
                  {t('settings.pinnedModels.dialogTitle')}
                </BrandDialogTitle>
                <BrandDialogClose className="text-tertiary hover:text-primary">
                  <X className="h-4 w-4" />
                </BrandDialogClose>
              </BrandDialogHeader>

              {/* Search */}
              <div className="border-b border-border px-4 py-2">
                <div className="relative">
                  <Search className="text-tertiary absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2" />
                  <input
                    type="text"
                    value={addModelSearch}
                    onChange={(e) => setAddModelSearch(e.target.value)}
                    placeholder={t('settings.pinnedModels.searchPlaceholder')}
                    className="flex w-full rounded-md border border-border bg-transparent py-1.5 pl-8 pr-3 text-[12px] focus-visible:border-[var(--brand-border,rgba(13,148,136,0.25))] focus-visible:outline-none"
                    autoFocus
                  />
                </div>
              </div>

              {/* Model list */}
              <div className="flex-1 overflow-auto px-2 py-2">
                {filteredModels.length === 0 ? (
                  <div className="text-tertiary px-3 py-6 text-center text-[12px]">
                    {allModels.length === 0
                      ? t('settings.pinnedModels.noApiModels')
                      : t('settings.pinnedModels.noMatch')}
                  </div>
                ) : (
                  <div className="space-y-0.5">
                    {filteredModelsWithVision.map((model) => (
                      <button
                        key={model.id}
                        type="button"
                        className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left transition-colors hover:bg-muted"
                        onClick={() => {
                          pinModel(providerType, model.id)
                          setAddModelSearch('')
                        }}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[12px] text-secondary">
                              {model.name}
                            </span>
                            {model.hasVision ? (
                              <Eye
                                className="h-3 w-3 shrink-0 text-[var(--brand,#0d9488)]"
                                aria-label={t('topbar.modelSwitcher.visionCapable')}
                              />
                            ) : null}
                          </div>
                          <div className="text-tertiary truncate font-mono text-[10px]">
                            {model.id}
                          </div>
                        </div>
                        <div className="ml-2 flex shrink-0 items-center gap-1.5">
                          {model.contextWindow != null && model.contextWindow > 0 && (
                            <span className="text-tertiary text-[9px]">
                              {model.contextWindow >= 1000000
                                ? `${(model.contextWindow / 1000000).toFixed(0)}M`
                                : model.contextWindow >= 1000
                                  ? `${(model.contextWindow / 1000).toFixed(0)}K`
                                  : ''}
                            </span>
                          )}
                          <Plus className="text-tertiary h-3.5 w-3.5" />
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Footer hint */}
              <BrandDialogFooter className="!min-h-0 !px-4 !py-2">
                <p className="text-tertiary text-[10px]">
                  {t('settings.pinnedModels.dialogHint', { count: filteredModels.length })}
                </p>
              </BrandDialogFooter>
            </BrandDialogContent>
          </BrandDialog>

          {/* Delete Confirm Dialog */}
          <BrandDialog
            open={!!deletingProviderId}
            onOpenChange={(open) => {
              if (!open) setDeletingProviderId(null)
            }}
          >
            <BrandDialogContent className="!w-[340px] !max-w-[340px] !p-0">
              <BrandDialogBody className="!pt-5">
                <BrandDialogTitle className="!text-[14px]">
                  {t('settings.modelManagement.confirmDeleteTitle')}
                </BrandDialogTitle>
                <p className="mt-2 text-[13px] leading-relaxed text-secondary">
                  {t('settings.modelManagement.confirmDeleteMessage', {
                    name: customProviders.find((p) => p.id === deletingProviderId)?.name || '',
                  })}
                </p>
              </BrandDialogBody>
              <BrandDialogFooter>
                <BrandButton
                  variant="outline"
                  className="h-8 text-[12px]"
                  onClick={() => setDeletingProviderId(null)}
                >
                  {t('settings.modelManagement.cancel')}
                </BrandButton>
                <BrandButton
                  variant="danger"
                  onClick={() => {
                    removeCustomProvider(deletingProviderId!)
                    setDeletingProviderId(null)
                  }}
                >
                  {t('settings.modelManagement.confirmDelete')}
                </BrandButton>
              </BrandDialogFooter>
            </BrandDialogContent>
          </BrandDialog>
        </div>
      )}
    </div>
  )
}

// =============================================================================
// New Provider Form
// =============================================================================

function NewProviderForm({ onClose }: { onClose: () => void }) {
  const t = useT()
  const { createCustomProvider } = useSettingsStore()
  const [name, setName] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiMode, setApiMode] =
    useState<import('@/store/settings.store').CustomApiMode>('chat-completions')

  const handleCreate = useCallback(() => {
    const ok = createCustomProvider({ name, baseUrl, apiMode })
    if (!ok) {
      toast.error(t('settings.toast.providerNameRequired'))
      return
    }
    toast.success(t('settings.toast.customProviderAdded'))
    onClose()
  }, [createCustomProvider, name, baseUrl, apiMode, t, onClose])

  return (
    <div
      className="space-y-3 rounded-lg border p-3.5 duration-200 animate-in fade-in slide-in-from-top-1"
      style={{
        borderColor: 'var(--brand-border, rgba(13,148,136,0.25))',
        background: 'var(--brand-bg, rgba(13,148,136,0.06))',
      }}
    >
      <div
        className="flex items-center gap-1.5 text-[12px] font-semibold"
        style={{ color: 'var(--brand-light, #14b8a6)' }}
      >
        <Plus className="h-3.5 w-3.5" />
        {t('settings.modelManagement.newProvider')}
      </div>
      <div className="space-y-2.5">
        <div>
          <label className="mb-1 block text-[11px] font-medium text-secondary">
            {t('settings.modelManagement.providerName')}
          </label>
          <BrandInput
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('settings.modelManagement.providerNamePlaceholder')}
            className="h-9 text-[13px]"
            autoFocus
          />
        </div>
        <div>
          <label className="mb-1 block text-[11px] font-medium text-secondary">
            {t('settings.customBaseUrl.label')}
          </label>
          <BrandInput
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder={t('settings.customBaseUrl.placeholder')}
            className="h-9 font-mono text-[12px]"
          />
        </div>
        <div>
          <label className="mb-1 block text-[11px] font-medium text-secondary">
            {t('settings.apiMode.label')}
          </label>
          <div className="flex gap-2">
            <button
              type="button"
              className={`flex-1 rounded-md px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                apiMode === 'chat-completions'
                  ? 'text-white'
                  : 'text-tertiary border border-border hover:bg-muted'
              }`}
              style={
                apiMode === 'chat-completions' ? { background: 'var(--brand, #0d9488)' } : undefined
              }
              onClick={() => setApiMode('chat-completions')}
            >
              Chat Completions
            </button>
            <button
              type="button"
              className={`flex-1 rounded-md px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                apiMode === 'responses'
                  ? 'text-white'
                  : 'text-tertiary border border-border hover:bg-muted'
              }`}
              style={apiMode === 'responses' ? { background: 'var(--brand, #0d9488)' } : undefined}
              onClick={() => setApiMode('responses')}
            >
              Responses API
            </button>
          </div>
          <p className="text-tertiary mt-1 text-[10px]">{t('settings.apiMode.hint')}</p>
        </div>
      </div>
      <div className="flex justify-end gap-2 border-t pt-3 dark:border-t">
        <BrandButton variant="outline" className="h-8 text-[12px]" onClick={onClose}>
          {t('settings.modelManagement.cancel')}
        </BrandButton>
        <button
          type="button"
          className="inline-flex h-8 items-center gap-1 rounded-md px-3 text-[12px] font-medium text-white transition-colors"
          style={{ background: 'var(--brand, #0d9488)' }}
          onClick={handleCreate}
        >
          <Plus className="h-3.5 w-3.5" />
          {t('settings.modelManagement.create')}
        </button>
      </div>
    </div>
  )
}

// =============================================================================
// LLM Gateway Card - Special provider card for Device Code Flow
// =============================================================================

/** Number formatting shared with the gateway console's home page: grouped
 *  thousands, up to 2 fraction digits, locale-aware; unknown → "—". */
function formatCreditNumber(value: unknown, locale: string): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value)
}

/** Packages that still carry spendable credit — the gateway console home
 *  page's visibility rule (`status !== 'expired' && remaining > 0`). The
 *  API already filters exhausted/expired lots server-side; this is the
 *  defensive client mirror. */
function activeCreditPackages(packages: CreditPackage[] | undefined): CreditPackage[] {
  return (Array.isArray(packages) ? packages : []).filter(
    (pkg) =>
      !!pkg &&
      pkg.status !== 'expired' &&
      typeof pkg.remaining_credit === 'number' &&
      pkg.remaining_credit > 0
  )
}

/** Earliest expiry epoch among the given packages (the console sorts by
 *  `expires_at` and quotes the first one). null when none carries a date. */
function earliestExpiryEpoch(packages: CreditPackage[]): number | null {
  let earliest: number | null = null
  for (const pkg of packages) {
    if (!pkg?.expires_at) continue
    const time = new Date(pkg.expires_at).getTime()
    if (!Number.isFinite(time)) continue
    if (earliest === null || time < earliest) earliest = time
  }
  return earliest
}

/** Date-only expiry formatting, pinned to Asia/Shanghai like the gateway
 *  console (claim windows and package windows are Shanghai-calendar based,
 *  so the quoted date must not shift with the viewer's timezone). */
function formatExpiryDate(epoch: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(epoch)
}

/** One source row (label left, amount right): used for the rare rows
 *  (legacy monthly pool, unknown-source catch-all) under the columns. */
function CreditSourceRow({
  label,
  amount,
  emptyText,
  expiryEpoch,
  locale,
  t,
}: {
  label: string
  amount: number | null
  emptyText: string | null
  expiryEpoch: number | null
  locale: string
  t: (key: string, params?: Record<string, string | number>) => string
}) {
  return (
    <div>
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-secondary">{label}</span>
        {amount !== null ? (
          <span className="text-tertiary font-mono">{formatCreditNumber(amount, locale)}</span>
        ) : (
          <span className="text-tertiary">{emptyText}</span>
        )}
      </div>
      {expiryEpoch !== null ? (
        <div className="text-tertiary/70 mt-0.5 text-[10px]">
          {t('settings.gatewayRateLimits.earliestExpiry', {
            date: formatExpiryDate(expiryEpoch, locale),
          })}
        </div>
      ) : null}
    </div>
  )
}

/** One source column (the console's stacked variant): label on top, the
 *  summed amount beneath, earliest expiry date last — the left/right
 *  split renders purchased | bonus with a divider between. */
function CreditSourceColumn({
  label,
  amount,
  emptyText,
  expiryEpoch,
  locale,
  t,
}: {
  label: string
  amount: number | null
  emptyText: string | null
  expiryEpoch: number | null
  locale: string
  t: (key: string, params?: Record<string, string | number>) => string
}) {
  return (
    <div className="min-w-0">
      <div className="truncate text-[11px] text-secondary">{label}</div>
      {amount !== null ? (
        <div className="mt-0.5 truncate font-mono text-[14px] font-semibold text-secondary">
          {formatCreditNumber(amount, locale)}
        </div>
      ) : (
        <div className="text-tertiary mt-0.5 truncate text-[11px]">{emptyText}</div>
      )}
      {expiryEpoch !== null ? (
        <div className="text-tertiary/70 mt-0.5 text-[10px]">
          {t('settings.gatewayRateLimits.earliestExpiry', {
            date: formatExpiryDate(expiryEpoch, locale),
          })}
        </div>
      ) : null}
    </div>
  )
}

/**
 * Console-style credit summary (the gateway console's 积分与用量 card):
 * a headline for the net available balance, then the console's LEFT/RIGHT
 * split — purchased packs | platform bonus packs — each column showing the
 * summed remaining credit plus the earliest expiry date. Per-package
 * progress bars are gone; the gateway console is the reference
 * presentation. The rare rows (legacy monthly pool, unknown-source
 * catch-all) stay as plain rows under the two-column block.
 *
 * The legacy synthetic `monthly` package renders as its own row only
 * while it is active with remaining credit — a 'disabled' legacy pool
 * renders nothing instead of a meaningless 0/0 bar.
 *
 * Forward compatibility — `source_type` is an OPEN set (the gateway may
 * add further reward forms):
 *  - New source_types routed into the EXISTING arrays (same pool, e.g.
 *    another bonus flavour) are summed into their row untouched — no row
 *    ever branches on source_type.
 *  - A genuinely NEW pool/array shows up as a positive gap between the
 *    net `available_credit` and the rendered rows; the catch-all "other
 *    credits" row renders that remainder so new reward forms never
 *    silently vanish. Negative gaps (outstanding debt, which this payload
 *    does not expose) are intentionally not rendered — quoting a negative
 *    "other" row would read as a balance error.
 */
function GatewayCreditPanel({
  result,
  t,
}: {
  result: RateLimitsResponse
  t: (key: string, params?: Record<string, string | number>) => string
}) {
  // Self-subscribed so the rows re-render when the user switches language.
  const locale = useI18nStore((s) => s.locale)
  const usage = result.credit_usage
  const monthly = usage?.monthly
  const monthlyActive =
    !!monthly &&
    monthly.status === 'active' &&
    typeof monthly.remaining_credit === 'number' &&
    monthly.remaining_credit > 0
  const topup = activeCreditPackages(usage?.topup_packages)
  const bonus = activeCreditPackages(usage?.bonus_packages)
  const sumRemaining = (packages: CreditPackage[]) =>
    packages.reduce((sum, pkg) => sum + pkg.remaining_credit, 0)
  // Catch-all for future reward forms: a positive gap between the net
  // balance and every rendered row means the gateway holds credit from a
  // source this UI does not know yet. Epsilon guards float noise (the API
  // quotes at most 2 fraction digits).
  const knownRemaining =
    (monthlyActive && monthly ? monthly.remaining_credit : 0) +
    sumRemaining(topup) +
    sumRemaining(bonus)
  const available =
    typeof result.available_credit === 'number' && Number.isFinite(result.available_credit)
      ? result.available_credit
      : null
  const unaccounted = available !== null ? available - knownRemaining : null
  const showUnaccounted = unaccounted !== null && unaccounted >= 0.01
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between border-b border-border/40 pb-1.5">
        <span className="text-[11px] font-medium text-secondary">
          {t('settings.gatewayRateLimits.availableCredit')}
        </span>
        <span className="font-mono text-[12px] font-semibold text-secondary">
          {formatCreditNumber(result.available_credit, locale)}
        </span>
      </div>
      {/* The console's left/right split: purchased | bonus, divider
          between (divide-x draws the column rule). */}
      <div className="grid grid-cols-2 divide-x divide-border/40">
        <div className="pr-3">
          <CreditSourceColumn
            label={t('settings.gatewayRateLimits.purchasedCredits')}
            amount={topup.length > 0 ? sumRemaining(topup) : null}
            emptyText={topup.length > 0 ? null : t('settings.gatewayRateLimits.noActiveTopup')}
            expiryEpoch={earliestExpiryEpoch(topup)}
            locale={locale}
            t={t}
          />
        </div>
        <div className="pl-3">
          <CreditSourceColumn
            label={t('settings.gatewayRateLimits.bonusCredits')}
            amount={bonus.length > 0 ? sumRemaining(bonus) : null}
            emptyText={bonus.length > 0 ? null : t('settings.gatewayRateLimits.noActiveBonus')}
            expiryEpoch={earliestExpiryEpoch(bonus)}
            locale={locale}
            t={t}
          />
        </div>
      </div>
      {monthlyActive && monthly ? (
        <CreditSourceRow
          label={t('settings.gatewayRateLimits.monthly')}
          amount={monthly.remaining_credit}
          emptyText={null}
          expiryEpoch={earliestExpiryEpoch([monthly])}
          locale={locale}
          t={t}
        />
      ) : null}
      {showUnaccounted ? (
        <CreditSourceRow
          label={t('settings.gatewayRateLimits.otherCredits')}
          amount={unaccounted}
          emptyText={null}
          expiryEpoch={null}
          locale={locale}
          t={t}
        />
      ) : null}
    </div>
  )
}

/** A claimable month exists: show the claim prompt (product copy). */
function isClaimPromptVisible(
  claim: GatewayMonthlyClaim | undefined
): claim is GatewayMonthlyClaim {
  return !!claim && claim.status === 'not_claimed'
}

/** Claim amount shown only for a positive-integer estimate; null renders without a number. */
function claimableAmount(claim: GatewayMonthlyClaim): number | null {
  return typeof claim.claimable_credit === 'number' &&
    Number.isInteger(claim.claimable_credit) &&
    claim.claimable_credit > 0
    ? claim.claimable_credit
    : null
}

/**
 * Monthly claim prompt inside the gateway card.
 *
 * Visibility is driven SOLELY by the gateway's monthly_claim hint — the
 * doc's contract, not a UI preference:
 *  - missing hint (old gateway) / 'claimed' / 'unknown' → renders nothing;
 *    'unknown' must NOT hide the surrounding balance info (the hint only
 *    gates this component, never the rate-limits block).
 *  - 'not_claimed' → the prompt with the product's copy. claimable_credit
 *    shows as the amount only when it is a positive integer; null shows the
 *    amount-less phrasing (null ≠ 0 — it must not read as "nothing left").
 *
 * Submit flow (submitMonthlyClaim in the provider layer):
 *  - success → show the receipt's ACTUAL credited amount (the estimate can
 *    differ: debt repayment consumes part of the reward), then re-query
 *    rate-limits so balance + bonus packages + the now-'claimed' status refresh.
 *  - 409 claim_month_expired → silently re-read rate-limits and submit with
 *    the fresh claim_month once (the month rolled over between render and click).
 *  - 403 denied / non-retriable billing_unavailable → inline error; the
 *    next successful rate-limits re-query re-evaluates the hint, so the
 *    prompt never loops on its own.
 *  - retriable billing_unavailable / unknown errors → inline error, the
 *    user can retry manually (no high-frequency auto polling).
 */
function MonthlyClaimPrompt({
  claim,
  onClaimed,
  t,
}: {
  claim: GatewayMonthlyClaim | undefined
  onClaimed: () => void
  t: (key: string, params?: Record<string, string | number>) => string
}) {
  const [claiming, setClaiming] = useState(false)
  const [claimedResult, setClaimedResult] = useState<MonthlyClaimResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const claimed = claimedResult !== null

  const handleSubmit = useCallback(async () => {
    if (claiming || claimed) return
    if (!claim || claim.status !== 'not_claimed') return
    const month = claim.claim_month
    setClaiming(true)
    setError(null)
    try {
      const result = await submitMonthlyClaim(month)
      if (Object.prototype.hasOwnProperty.call(result, 'receipt')) {
        setClaimedResult(result as MonthlyClaimResponse)
        // The balance just changed: drop the shared composer reading so the
        // mounted banners (credit warning, claim prompt) do not keep acting on
        // the pre-claim number.
        invalidateGatewayRateLimits()
        onClaimed()
        return
      }
      const failure = result as
        | Exclude<MonthlyClaimResponse, MonthlyClaimResponse>
        | { kind: string; error?: { message?: string } }
      if ('kind' in failure && failure.kind === 'expired') {
        // Month rolled over between render and click: re-read the hint and
        // submit with the fresh claim_month — exactly once, silently.
        // Forced: a cached reading would carry the OLD month and this retry
        // would decide there is nothing to do.
        const fresh = await getGatewayRateLimits({ refresh: true })
        const freshClaim = fresh.monthly_claim
        if (isClaimPromptVisible(freshClaim) && freshClaim.claim_month !== month) {
          const retry = await submitMonthlyClaim(freshClaim.claim_month)
          if (Object.prototype.hasOwnProperty.call(retry, 'receipt')) {
            setClaimedResult(retry as MonthlyClaimResponse)
            invalidateGatewayRateLimits()
            onClaimed()
            return
          }
        }
      }
      const message =
        ('error' in failure && failure.error?.message) ||
        t('settings.gatewayRateLimits.claimFailed')
      setError(message)
    } catch (e) {
      // Thrown paths: not-logged-in / session-expired (credential resolution).
      setError((e as Error).message || t('settings.gatewayRateLimits.claimFailed'))
    } finally {
      setClaiming(false)
    }
  }, [claim, claiming, claimed, onClaimed, t])

  // Terminal success view: receipt-based copy. Still gated by the hint —
  // the parent stops rendering this component once the refreshed status
  // says 'claimed'; this local view covers the frames before that lands.
  if (claimed && claimedResult) {
    const credited = claimedResult.receipt.credited_credit
    return (
      <div className="rounded-md border border-[var(--brand-border,rgba(13,148,136,0.25))] bg-[var(--brand-bg,rgba(13,148,136,0.06))] px-2.5 py-2 text-[11px]">
        <span className="font-medium text-secondary">
          {t('settings.gatewayRateLimits.claimedTitle', { count: credited })}
        </span>
        <span className="text-tertiary ml-1">
          {t('settings.gatewayRateLimits.claimedCredited')}
        </span>
      </div>
    )
  }

  if (!isClaimPromptVisible(claim)) return null

  const amount = claimableAmount(claim)
  return (
    <div className="space-y-1.5 rounded-md border border-[var(--brand-border,rgba(13,148,136,0.25))] bg-[var(--brand-bg,rgba(13,148,136,0.06))] p-2.5">
      <p className="text-[11px] font-medium text-secondary">
        {t('settings.gatewayRateLimits.claimTitle')}
      </p>
      <p className="text-tertiary text-[11px]">
        {amount !== null
          ? t('settings.gatewayRateLimits.claimAmount', { count: amount })
          : t('settings.gatewayRateLimits.claimAmountUnknown')}
      </p>
      {error && <p className="break-all text-[11px] text-red-500">{error}</p>}
      <BrandButton
        variant="primary"
        className="h-7 text-[11px]"
        onClick={handleSubmit}
        disabled={claiming}
      >
        {claiming
          ? t('settings.gatewayRateLimits.claiming')
          : t('settings.gatewayRateLimits.claimNow')}
      </BrandButton>
    </div>
  )
}

export function LLMGatewayCard({
  isExpanded,
  onToggle,
}: {
  isExpanded: boolean
  onToggle: () => void
}) {
  const t = useT()
  const {
    triggerProviderRefresh,
    pinModel,
    unpinModel,
    removePinnedModels,
    markPinnedModelsSeen,
    getStalePinnedModels,
    pinnedModelsByProvider,
    modelCredentialStatus,
    modelCredentialStatusError,
    setModelCredentialStatusError,
  } = useSettingsStore()
  // Seed from the synchronous pair so a logged-in user never renders the
  // logged-out card for a frame; the effect below upgrades this to the
  // session-aware answer (which also counts the durable refresh record).
  const [isLoggedIn, setIsLoggedIn] = useState(() => hasStoredTokens())
  const [allModels, setAllModels] = useState<Array<{ id: string; name: string }>>([])
  /**
   * How the card's model list was obtained. 'failed' means the /models fetch
   * produced no usable catalog — the list is UNKNOWN, so no pin may be
   * flagged stale. 'empty' is authoritative (the gateway answered and serves
   * no models). 'ready' means the list has content.
   */
  const [catalogStatus, setCatalogStatus] = useState<ProviderCatalogStatus>('failed')
  const [showModelPicker, setShowModelPicker] = useState(false)
  const [modelSearch, setModelSearch] = useState('')
  const [addingManual, setAddingManual] = useState(false)
  const [manualDraft, setManualDraft] = useState('')

  // Rate-limits query state for the quota progress bars
  const [rateLimitsLoading, setRateLimitsLoading] = useState(false)
  const [rateLimitsResult, setRateLimitsResult] = useState<RateLimitsResponse | null>(null)
  const [rateLimitsError, setRateLimitsError] = useState<string | null>(null)

  // Inline auth flow state
  const [authState, setAuthState] = useState<
    AuthState & { userCode?: string; verificationUri?: string }
  >({
    status: 'idle',
  })
  // Set when a LOGOUT's purge fails (not a login failure): the error state
  // then must NOT hand the card body to the device-flow auth panel — the
  // logout retry button lives in the normal logged-in panel, and hiding it
  // would leave a surviving credential with no way to purge it.
  const [logoutPurgeFailed, setLogoutPurgeFailed] = useState(false)
  const [copied, setCopied] = useState(false)

  const isAuthRunning =
    authState.status === 'requesting' ||
    authState.status === 'waiting' ||
    authState.status === 'polling'

  // The "logged in" badge alone is not the truth: the api-key row survives
  // long enough to look logged-in even after the gateway session died. The
  // auth layer records the real state, so drive the badge from it and offer
  // a re-login instead of pushing the user to log out.
  //
  // A "missing" status while the api-key row still exists is contradictory:
  // the auth layer found no usable token while the card found a stored key.
  // That is a dead session whose credentials were purged (the key may even
  // have been deleted when the session expired), so treat it as expired too.
  const sessionExpired =
    modelCredentialStatus === 'expired' || (modelCredentialStatus === 'missing' && isLoggedIn)

  // While the Device Code Flow is running (or just finished / failed) the
  // auth panel takes over the card body — this is also how a re-login for an
  // expired session shows the user code.
  // EXCEPTION (Sourcery: "Purge failure hides logout retry"): a logout that
  // failed to purge sets status 'error' WITHOUT any device flow having run.
  // Rendering the auth panel for it would swallow the normal logged-in panel
  // — where the logout button lives — leaving no way to retry the purge.
  // Only a flow that actually started (or a live success) takes over the
  // body; a purge-error error state keeps the logged-in panel visible (the
  // toast + the modelCredentialStatusError banner surface the failure).
  const isDeviceFlowError = authState.status === 'error' && !logoutPurgeFailed
  const isDeviceFlowActive = isAuthRunning || authState.status === 'success' || isDeviceFlowError

  const pinnedIds = pinnedModelsByProvider[LLM_GATEWAY_PROVIDER_TYPE] || []
  // A failed or empty gateway catalog cannot prove a pin was delisted.
  const staleIds = useMemo(
    () =>
      new Set(
        getStalePinnedModels(
          LLM_GATEWAY_PROVIDER_TYPE,
          allModels.map((m) => m.id),
          catalogStatus
        )
      ),
    [getStalePinnedModels, allModels, catalogStatus]
  )
  const pinned = pinnedIds.map((id) => {
    const found = allModels.find((m) => m.id === id)
    return { ...(found || { id, name: id }), stale: staleIds.has(id) }
  })

  const handleClearStalePinnedGateway = useCallback(() => {
    const ids = [...staleIds]
    if (ids.length === 0) return
    const removed = removePinnedModels(LLM_GATEWAY_PROVIDER_TYPE, ids)
    if (removed.length > 0) {
      toast.success(t('settings.pinnedModels.staleRemoved', { count: removed.length }))
    }
  }, [staleIds, removePinnedModels, t])

  const unpinned = allModels.filter((m) => !pinnedIds.includes(m.id))
  const filteredUnpinned = !modelSearch.trim()
    ? unpinned
    : unpinned.filter(
        (m) =>
          m.id.toLowerCase().includes(modelSearch.toLowerCase()) ||
          m.name.toLowerCase().includes(modelSearch.toLowerCase())
      )

  // Enrich with vision capability for the "add model" picker (LLM Gateway).
  // supportsImageInput is a sync snapshot lookup that never throws.
  const filteredUnpinnedWithVision = useMemo(() => {
    return filteredUnpinned.map((m) => ({
      ...m,
      hasVision: supportsImageInput(m.id, LLM_GATEWAY_PROVIDER_TYPE),
    }))
  }, [filteredUnpinned])

  // Check login status.  Errors here previously left `isLoggedIn = false`
  // silently — the same "key disappeared" symptom users reported for built-in
  // providers.  Surface a toast so users know it's a transient DB init issue.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        // The session IS the token pair (#277), plus the durable refresh
        // record that the next dispatch would restore it from — a browser
        // that evicted localStorage is still logged in.
        const loggedIn = await hasStoredSession()
        if (!cancelled) setIsLoggedIn(loggedIn)
      } catch (error) {
        if (cancelled) return
        console.error('[LLMGatewayCard] Failed to check login status:', error)
        toast.error(t('settings.toast.apiKeyLoadFailed'))
        setIsLoggedIn(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [isExpanded, t])

  // Fetch models when logged in
  useEffect(() => {
    if (!isLoggedIn || !isExpanded) return
    let cancelled = false
    let refreshVersion: number | null = null
    let authGenerationAtStart: number | null = null
    ;(async () => {
      try {
        const baseURL = getLLMGatewayBaseURL()
        const clientId = getLLMGatewayClientId()
        const generationBeforeToken = getGatewayAuthSessionGeneration()
        const token = await getValidAccessToken(baseURL, clientId)
        if (
          !token &&
          !cancelled &&
          hasStoredTokens() &&
          generationBeforeToken === getGatewayAuthSessionGeneration()
        ) {
          // A transient refresh failure leaves the credential pair in place,
          // but the previous catalog can no longer be treated as verified.
          const gateway = await import('@/agent/providers/llm-gateway-provider')
          if (cancelled || generationBeforeToken !== getGatewayAuthSessionGeneration()) return
          refreshVersion = gateway.beginGatewayCatalogRefresh()
          gateway.registerGatewayModels([], 'failed', refreshVersion)
          setAllModels(
            getModelsForProvider(LLM_GATEWAY_PROVIDER_TYPE).map((m) => ({ id: m.id, name: m.name }))
          )
          setCatalogStatus('failed')
          return
        }
        if (token && !cancelled) {
          authGenerationAtStart = getGatewayAuthSessionGeneration()
          const gateway = await import('@/agent/providers/llm-gateway-provider')
          if (cancelled) return
          refreshVersion = gateway.beginGatewayCatalogRefresh()
          // Hard deadline mirroring the login discovery path
          // (withDiscoveryDeadline / MODEL_DISCOVERY_TIMEOUT_MS in
          // lib/gateway-login.ts): a gateway that never answers /v1/models
          // must not leave this refresh hanging. On expiry the fetch's
          // AbortError propagates into the catch below — which (Sourcery:
          // "Timeout leaves stale catalog authoritative") DOWNGRADES the
          // previously registered catalog to 'failed' (unknown) so
          // reconciliation and the stale-pin sweep defer instead of serving
          // the outdated model IDs as authoritative during the outage, and
          // commits the same unknown to the card-local status.
          const { models, status, authGeneration, reauthRequired } =
            await gateway.prepareGatewayModels(
              token,
              AbortSignal.timeout(MODEL_DISCOVERY_TIMEOUT_MS),
              true,
              (generation) => {
                authGenerationAtStart = generation
              },
              authGenerationAtStart
            )
          if (reauthRequired) {
            if (cancelled || !gateway.isGatewayCatalogRefreshCurrent(refreshVersion)) return
            gateway.clearGatewayCatalogForReauth(refreshVersion)
            setAllModels([])
            setCatalogStatus('failed')
            return
          }
          // A logout/relogin that superseded this effect run must not
          // register its stale catalog: re-check cancellation after EVERY
          // await — the token fetch above, the /models fetch here, and the
          // dynamic imports below. A superseded run that returns late would
          // otherwise overwrite the newer session's registration.
          if (
            cancelled ||
            (authGeneration !== undefined && authGeneration !== getGatewayAuthSessionGeneration())
          )
            return
          if (!gateway.isGatewayCatalogRefreshCurrent(refreshVersion)) {
            if (status === 'ready')
              gateway.retainSupersededGatewayModels(
                models,
                authGeneration ?? authGenerationAtStart!
              )
            return
          }
          // Register the fetched catalog with the gateway provider, not
          // just this card's local list: a login whose discovery failed
          // committed an EMPTY registration, and without this the provider
          // would stay registered without usable models until another
          // operation re-registered it (finding: "login succeeds with an
          // unusable model catalog"). contextWindow is resolved per model
          // the same way prepareGatewayModels does — re-registering without
          // it would silently drop the configured context limits.
          //
          // Register every result so a failed refresh downgrades the catalog
          // status while the registry retains its last successful model list.
          if (
            cancelled ||
            (authGeneration !== undefined &&
              authGeneration !== getGatewayAuthSessionGeneration()) ||
            !gateway.isGatewayCatalogRefreshCurrent(refreshVersion)
          )
            return
          gateway.registerGatewayModels(models, status, refreshVersion)
          // Same staleness gate before the card-local state writes: a run
          // whose session was superseded must not touch setAllModels or the
          // pin-seen marks of the newer session either.
          if (
            cancelled ||
            (authGeneration !== undefined &&
              authGeneration !== getGatewayAuthSessionGeneration()) ||
            !gateway.isGatewayCatalogRefreshCurrent(refreshVersion)
          )
            return
          setAllModels(
            status === 'failed' || status === 'empty'
              ? getModelsForProvider(LLM_GATEWAY_PROVIDER_TYPE).map((m) => ({
                  id: m.id,
                  name: m.name,
                }))
              : models.map((m) => ({ id: m.id, name: m.name }))
          )
          setCatalogStatus(status)
          // Gateway /models response is authoritative — record confirmed pins
          // so pins absent from a later fetch get flagged as stale.
          if (models.length > 0) {
            markPinnedModelsSeen(
              LLM_GATEWAY_PROVIDER_TYPE,
              models.map((m) => m.id)
            )
          }
        }
      } catch {
        // The refresh timed out or failed outright. A previously SUCCESSFUL
        // catalog that is still registered while the gateway is unreachable
        // would stay 'ready' — reconciliation and the stale-pin sweep would
        // keep treating its outdated model IDs as authoritative for the
        // whole outage (Sourcery: "Timeout leaves stale catalog
        // authoritative"). Degrade the registry to 'failed' (unknown —
        // never an authoritative empty list) so consumers defer until the
        // next refresh succeeds, and mirror that unknown in the card-local
        // status so the settings UI defers in step. A superseded run
        // (logout/relogin cancelled this effect) must not touch either.
        if (
          cancelled ||
          refreshVersion === null ||
          authGenerationAtStart !== getGatewayAuthSessionGeneration()
        )
          return
        try {
          const [
            { registerGatewayModels, isGatewayCatalogRefreshCurrent },
            { getProviderCatalogStatus },
          ] = await Promise.all([
            import('@/agent/providers/llm-gateway-provider'),
            import('@/agent/providers/types'),
          ])
          if (
            cancelled ||
            authGenerationAtStart !== getGatewayAuthSessionGeneration() ||
            !isGatewayCatalogRefreshCurrent(refreshVersion)
          )
            return
          // Downgrade ANY authoritative registration ('ready' AND 'empty' —
          // Sourcery round 9, 🟠 "Gateway outage keeps stale empty status"):
          // a prior successful EMPTY catalog that stays 'empty' through the
          // outage is still treated as authoritative by discovery, so the
          // sweep would remove its seen pins and reconciliation would still
          // act on it while the gateway cannot confirm anything. Only a
          // 'failed' (unknown) registration needs no downgrade.
          const currentStatus = getProviderCatalogStatus(LLM_GATEWAY_PROVIDER_TYPE)
          if (currentStatus === 'ready' || currentStatus === 'empty') {
            registerGatewayModels(
              getModelsForProvider(LLM_GATEWAY_PROVIDER_TYPE).map((m) => ({
                id: m.id,
                name: m.name,
                capabilities: ['code', 'writing', 'reasoning'] as const,
                contextWindow: getModelContextWindow(LLM_GATEWAY_PROVIDER_TYPE, m.id),
              })),
              'failed',
              refreshVersion
            )
          }
        } catch {
          /* registry not initialised — nothing to downgrade */
        }
        const { isGatewayCatalogRefreshCurrent } =
          await import('@/agent/providers/llm-gateway-provider')
        if (
          cancelled ||
          authGenerationAtStart !== getGatewayAuthSessionGeneration() ||
          !isGatewayCatalogRefreshCurrent(refreshVersion)
        )
          return
        setAllModels(
          getModelsForProvider(LLM_GATEWAY_PROVIDER_TYPE).map((m) => ({ id: m.id, name: m.name }))
        )
        setCatalogStatus('failed')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [isLoggedIn, isExpanded, markPinnedModelsSeen])

  // Direct Device Code Flow — triggered by the login button, no extra dialog
  const handleLogin = useCallback(async () => {
    const baseURL = getLLMGatewayBaseURL()
    const clientId = getLLMGatewayClientId()

    // A login is starting — a previous logout purge failure must not
    // suppress THIS flow's error panel (the flag only belongs to the
    // logout-purge path).
    setLogoutPurgeFailed(false)
    if (!clientId) {
      setAuthState({ status: 'error', error: t('settings.gateway.clientIdMissing') })
      return
    }

    // Set when the in-lock freshness re-read finds the login superseded
    // (a concurrent logout re-labelled the credential status) — the error
    // UI write happens after the lock releases so the critical section
    // stays free of non-credential UI work.
    let staleAfterLock = false

    try {
      // Capture the attempt start BEFORE approval: approval can take
      // minutes, and a logout during it must invalidate this attempt.
      const attemptStartedAt = Date.now()
      const tokens = await performDeviceCodeFlow(baseURL, clientId, (state) => {
        setAuthState(state)
      })
      const result = await applyGatewayLoginTokens(tokens.access_token, {
        attemptStartedAt,
        onCommit: () => persistDeviceLoginTokens(tokens, clientId, baseURL),
      })
      // Session-freshness guard: a logout may have committed in another tab
      // between applyGatewayLoginTokens releasing the credential lock and
      // this point (model preparation runs outside the lock). Relabeling
      // that logout as a live login here would leave the UI inconsistent
      // with the cleared credentials. Both getGatewayCredentialStatus() and
      // the settings store's modelCredentialStatus are TAB-LOCAL — the
      // status field is excluded from the cross-tab settings snapshots
      // (settings.store.ts partialize), so another tab's logout leaves a
      // stale 'valid' here. Re-derive the freshness verdict from the SHARED
      // credential state instead: the llm-gateway-tokens cache in
      // localStorage is written by our own commit (onCommit →
      // persistDeviceLoginTokens) and removed by every logout/expiry wipe
      // (clearStoredTokens) in any tab, so an empty cache means a concurrent
      // logout won. (A superseded commit does not reach this guard — it
      // rejects and lands in the catch below.)
      if (!hasStoredTokens()) {
        setAuthState({
          status: 'error',
          error: t('settings.gateway.authFailed'),
        })
        return
      }
      // Atomicity guard for the UI commit below: the freshness read above
      // and these state writes are not one critical section, so a concurrent
      // logout could still commit between them (seeing live tokens then
      // rendering "Logged in" over purged credentials). Re-read the SHARED
      // credential state INSIDE the credential lock — the same lock every
      // login/logout commit holds — so the check-and-set is atomic across
      // tabs: a logout's clearStoredTokens purges the token cache and the
      // access-token shadow under this lock, so its commit orders BEFORE our
      // in-lock re-read and we keep its verdict instead of overwriting it
      // with our confirmation.
      await withGatewayCredentialLock(async function commitGatewayLoginCardLocked() {
        // The shared credential is the token pair alone (#277): `clearStoredTokens`
        // clears it under this same lock, which is what orders a concurrent
        // logout against this commit. The api-key shadow used to be an extra
        // term here, but it is a best-effort mirror — requiring it turned a
        // login whose shadow write failed into "no login".
        const sharedCredentialAlive = hasStoredTokens()
        if (!sharedCredentialAlive) {
          staleAfterLock = true
          return
        }
        setAllModels(result.models)

        setIsLoggedIn(true)
        // A successful (re-)login ends the expired state — clear it so the
        // badge returns to "Logged in" and the re-login button disappears.
        // Written INSIDE the credential lock after the fresh re-read above,
        // so it cannot overwrite a concurrent logout's 'missing'/'expired'
        // commit (any logout ordering after our re-read would itself hold
        // the lock and commit first).
        useSettingsStore.getState().setGatewayCredentialStatus('valid')
        setAuthState({ status: 'idle' })
        // Drop the stale quota/error state so it is refetched with the new token.
        setRateLimitsResult(null)
        setRateLimitsError(null)
      })
      if (staleAfterLock) {
        setAuthState({
          status: 'error',
          error: t('settings.gateway.authFailed'),
        })
        return
      }
      triggerProviderRefresh()
    } catch (e) {
      setAuthState({
        status: 'error',
        error: (e as Error).message || t('settings.gateway.authFailed'),
      })
    }
  }, [triggerProviderRefresh, t])

  const handleLogout = useCallback(async () => {
    // Set when the in-lock re-read finds a newer login won — the "leave the
    // newer login's UI alone" bail-out happens after the lock releases.
    let logoutSuperseded = false
    // Drop the local flag FIRST: logoutGatewayAuth() records the credential
    // status as "missing", and a missing status next to a still-present
    // api-key row reads as a dead session — an explicit logout must not
    // flash the "login expired" re-login state.
    setIsLoggedIn(false)
    // A purge failure (storage outage, timed-out key-store op) rejects —
    // a surviving refresh-token backup can resurrect the session, so the
    // logout is NOT complete. Surface it as a retryable failure instead of
    // letting the rejection escape unhandled while the card already reads
    // "logged out".
    try {
      await logoutGatewayAuth()
      // The purge succeeded — clear a previous attempt's failure flag so a
      // later login error renders the auth panel again.
      setLogoutPurgeFailed(false)
    } catch (e) {
      console.error('[LLMGatewayCard] logout purge failed:', e)
      const message =
        e instanceof Error && e.message ? e.message : t('settings.gateway.logoutFailed')
      // The error state must not hand the card body to the device-flow auth
      // panel: the logout retry lives in the normal logged-in panel (the
      // badge re-derivation below keeps it visible when a credential
      // survived). The toast here is the failure surface.
      setLogoutPurgeFailed(true)
      // A surviving refresh-token backup can resurrect the session — the
      // card must not read as definitively logged out: re-derive the badge
      // from the actual stored credentials so the logout action (and its
      // retry) stays available. The badge reads the ACCESS-token shadow,
      // but the SESSION lives in the refresh-token backup — when the
      // backup purge failed, the shadow read alone would report "logged
      // out" while a refresh still resurrects the session, hiding the
      // logout control needed to retry the purge. Check BOTH keys: any
      // survivor keeps the card logged in.
      try {
        const { loadApiKey } = await import('@/security/api-key-store')
        // The refresh-token record is the gateway's only durable credential
        // state (#277): a surviving record means a refresh can still
        // resurrect the session, so the card must keep the logout control.
        const refreshBackup = await loadApiKey(LLM_GATEWAY_REFRESH_TOKEN_KEY_ID)
        setIsLoggedIn(!!refreshBackup)
      } catch {
        // The key reads failed too — keep isLoggedIn false; the banner below
        // still surfaces the purge failure.
      }
      setAuthState({
        status: 'error',
        error: message,
      })
      toast.error(message)
      return
    }
    // Session-freshness guard: a login may have committed in another tab
    // between logoutGatewayAuth() releasing the credential lock and this
    // point (device-flow approval takes minutes, so the window is real).
    // Overwriting that login's settings state (hasApiKey=false,
    // modelCredentialStatus='missing', empty model list) would corrupt a
    // live session. getGatewayCredentialStatus() is a module-local mirror
    // that another tab's commit can leave stale in THIS tab — re-derive the
    // freshness verdict from the LIVE shared key store instead: the SQLite
    // refresh-token record is what a login writes and what a logout purges
    // (#277), so a surviving record after our purge means a newer login won;
    // leave its state alone. (The purge above already awaited the credential
    // lock, so this read is ordered after our own commit.)
    const postLogoutRecord = await loadApiKey(LLM_GATEWAY_REFRESH_TOKEN_KEY_ID)
    if (postLogoutRecord) {
      // A newer login committed after the logout: treat this tab like the
      // post-login state instead of forcing logged-out UI over it.
      setIsLoggedIn(true)
      return
    }
    // Atomicity: re-read the SHARED credential state and clear the card's
    // logged-in UI INSIDE the credential lock — the same lock the purge in
    // logoutGateway() held and any concurrent login's commit holds — so the
    // check-and-set is atomic across tabs: live shared credentials read here
    // mean a newer login committed and won (leave its UI alone); the writes
    // below cannot corrupt a login that commits after the re-read, because
    // that login must first acquire this same lock. Without the lock, the
    // interleaving [logout purges → login commits + paints → logout's
    // post-lock UI clears] would render "not logged in" over a live session.
    // The settings store's modelCredentialStatus is TAB-LOCAL (excluded from
    // the cross-tab settings snapshots — settings.store.ts partialize), so
    // the verdict is derived from the shared llm-gateway-tokens cache and
    // the access-token shadow instead: those are exactly what a login
    // commits and what a logout purges, in every tab. An empty token cache
    // cannot come from a concurrent login (its commit repopulates it inside
    // this lock); clearing our own logged-out UI remains correct for it.
    await withGatewayCredentialLock(async function commitGatewayLogoutCardLocked() {
      // Same ordering as the login guard: the token pair is the shared
      // credential state a concurrent login commits and a logout purges.
      const concurrentLoginAlive = hasStoredTokens()
      if (concurrentLoginAlive) {
        logoutSuperseded = true
        return
      }
      setAllModels([])
      setAuthState({ status: 'idle' })
      // An explicit logout is not an expiry — record it so the UI shows the
      // "not logged in" state instead of the "login expired" one. Guarded by
      // the in-lock re-read above: that guard confirmed the shared
      // credentials were gone (no newer login won) just before this write,
      // and the lock keeps that pairing atomic against a concurrent commit.
      useSettingsStore.getState().setGatewayCredentialStatus('missing')
      // Clear cached rate-limits so next login refetches
      setRateLimitsResult(null)
      setRateLimitsError(null)
    })
    if (logoutSuperseded) {
      setIsLoggedIn(true)
      return
    }
    triggerProviderRefresh()
  }, [triggerProviderRefresh, t])

  const handleCopyCode = useCallback(() => {
    if (authState.userCode) {
      navigator.clipboard.writeText(authState.userCode)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    }
  }, [authState.userCode])

  const handleAddManual = useCallback(() => {
    const trimmed = manualDraft.trim()
    if (!trimmed) return
    pinModel(LLM_GATEWAY_PROVIDER_TYPE, trimmed)
    setManualDraft('')
    setAddingManual(false)
  }, [manualDraft, pinModel])

  /**
   * Read the gateway's rate-limits / credit state.
   *
   * @param force Bypass the shared cache. The auto-load on expand does NOT
   * force: it fires whenever the card is opened and is exactly the kind of
   * read the cache exists to share with the composer banners. The explicit
   * Refresh button and the post-claim re-read DO force, because both are
   * asking for data newer than whatever is already on screen.
   */
  const handleFetchRateLimits = useCallback(
    async (force = false) => {
      // Fence the result against an account swap. The cache drops its entry on a
      // session change, but a request that was ALREADY in flight still resolves
      // with the previous account's balance — and storing it would show one
      // account's credit under another's login.
      const generationAtStart = getGatewayAuthSessionGeneration()
      setRateLimitsLoading(true)
      setRateLimitsError(null)
      try {
        const result = force
          ? await getGatewayRateLimits({ refresh: true })
          : await getGatewayRateLimits()
        if (generationAtStart !== getGatewayAuthSessionGeneration()) return
        setRateLimitsResult(result)
        if (process.env.NODE_ENV !== 'production') {
          console.log('[llm-gateway] GET /v1/rate-limits response:', result)
        }
      } catch (e) {
        if (generationAtStart !== getGatewayAuthSessionGeneration()) return
        const msg = (e as Error).message || t('settings.gatewayRateLimits.queryFailed')
        setRateLimitsError(msg)
        if (process.env.NODE_ENV !== 'production') {
          console.error('[llm-gateway] GET /v1/rate-limits error:', e)
        }
      } finally {
        setRateLimitsLoading(false)
      }
    },
    [t]
  )

  // Auto-fetch rate limits when the card is expanded and logged in
  useEffect(() => {
    if (!isLoggedIn || !isExpanded) return
    if (rateLimitsResult || rateLimitsError) return // already loaded this session
    void handleFetchRateLimits()
  }, [isLoggedIn, isExpanded, handleFetchRateLimits, rateLimitsResult, rateLimitsError])

  // Surface the auth layer's persisted credential-state write failure: a
  // purge/status write that failed (storage outage, timed-out key-store op)
  // leaves modelCredentialStatusError set in the store — without a
  // production reader the hint vanished once the transient logout/auth
  // error state cleared, and the card silently trusted a status that may
  // not reflect the stores. Show a retryable banner while expanded; a
  // retry button clears the flag (the next status write re-records it if
  // the failure persists).
  const handleDismissCredentialStatusError = useCallback(() => {
    setModelCredentialStatusError(null)
  }, [setModelCredentialStatusError])

  return (
    <div
      className="overflow-hidden rounded-lg border border-[var(--brand-border,rgba(13,148,136,0.25))]"
      style={{ background: isExpanded ? 'var(--brand-bg, rgba(13,148,136,0.04))' : undefined }}
    >
      {/* Header */}
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center justify-between px-3.5 py-2.5 text-left transition-colors hover:bg-muted/30"
      >
        <div className="flex items-center gap-2">
          {isExpanded ? (
            <ChevronDown className="text-tertiary h-4 w-4" />
          ) : (
            <ChevronRight className="text-tertiary h-4 w-4" />
          )}
          <div
            className="h-2 w-2 shrink-0 rounded-full"
            style={{
              background: sessionExpired
                ? '#f59e0b'
                : isLoggedIn
                  ? 'var(--brand,#0d9488)'
                  : 'var(--border,#2a2a2a)',
              boxShadow: isLoggedIn && !sessionExpired ? '0 0 6px var(--brand,#0d9488)' : 'none',
            }}
          />
          <span className="text-[13px] font-semibold text-secondary">
            {t('settings.gateway.name')}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {sessionExpired ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-500">
              <AlertTriangle className="h-3 w-3" />
              {t('settings.gateway.loginExpired')}
            </span>
          ) : isLoggedIn ? (
            <span className="bg-[var(--brand,#0d9488)]/10 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium text-[var(--brand,#0d9488)]">
              {t('settings.gateway.loggedIn')}
            </span>
          ) : isAuthRunning ? (
            <span className="text-tertiary inline-flex items-center gap-1 text-[10px]">
              <Loader2 className="h-3 w-3 animate-spin" />
              {t('settings.gateway.loggingIn')}
            </span>
          ) : (
            <span className="text-tertiary/60 text-[10px]">{t('settings.gateway.loggedOut')}</span>
          )}
        </div>
      </button>

      {/* Expanded Content */}
      {isExpanded && (
        <div className="space-y-3 border-t border-border/60 px-3.5 py-3">
          {/* Auth layer's persisted credential-state write failure: the
              stored status may not reflect the actual stores (a purge that
              failed can resurrect the session, a timed-out write may still
              land). Offer a dismiss — the next token operation re-records
              the flag if the failure persists. */}
          {modelCredentialStatusError && (
            <div className="flex items-start justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-2.5 py-2 dark:border-red-900 dark:bg-red-950/40">
              <p className="break-all text-[11px] text-red-600 dark:text-red-400">
                {modelCredentialStatusError}
              </p>
              <button
                type="button"
                onClick={handleDismissCredentialStatusError}
                className="shrink-0 text-[11px] text-red-600 underline dark:text-red-400"
              >
                {t('common.dismiss')}
              </button>
            </div>
          )}
          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-medium text-secondary">
                {t('settings.gateway.serviceUrl')}
              </p>
              {/* Recharge entry: opens the Nutstore AI console, where the
                  credit balance is managed (and where login lives too).
                  Always visible — a user who is out of credit may well be
                  logged out as well, and the console is the single place
                  that handles both. */}
              <button
                type="button"
                onClick={() =>
                  window.open(getNutstoreAIConsoleJumpURL(), '_blank', 'noopener,noreferrer')
                }
                className="shrink-0 rounded-md border border-[var(--brand-border,rgba(13,148,136,0.25))] px-2 py-1 text-[11px] font-medium text-[var(--brand-light,#14b8a6)] transition-colors hover:bg-[var(--brand-bg,rgba(13,148,136,0.06))]"
              >
                {t('settings.gateway.recharge')} →
              </button>
            </div>
            <p className="text-tertiary mt-0.5 font-mono text-[11px]">
              {getNutstoreAIConsoleURL()}
            </p>
          </div>

          {isLoggedIn && !isDeviceFlowActive ? (
            <>
              {/* Pinned models (user's selected models) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-[12px] font-medium text-secondary">
                    {t('settings.pinnedModels.title')}
                  </label>
                  <span className="text-tertiary text-[10px] font-medium">
                    {t('settings.pinnedModels.count', { count: pinned.length })}
                  </span>
                </div>

                {pinned.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {pinned.map((m) => (
                      <span
                        key={m.id}
                        title={m.stale ? t('settings.pinnedModels.staleTooltip') : undefined}
                        className={
                          m.stale
                            ? 'group inline-flex cursor-default items-center gap-1 rounded-full border border-dashed border-amber-500/50 bg-amber-500/10 px-2 py-[3px] text-[11px] text-amber-500 transition-colors'
                            : 'text-[var(--brand-light,#14b8a6)]/80 group inline-flex cursor-default items-center gap-1 rounded-full border border-[var(--brand-border,rgba(13,148,136,0.12))] bg-[var(--brand-bg,rgba(13,148,136,0.05))] px-2 py-[3px] text-[11px] transition-colors'
                        }
                      >
                        {m.stale ? <AlertTriangle className="h-3 w-3 shrink-0" /> : null}
                        {m.name}
                        <button
                          type="button"
                          className="text-tertiary invisible hover:text-[#ef4444] group-hover:visible"
                          onClick={() => unpinModel(LLM_GATEWAY_PROVIDER_TYPE, m.id)}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                    {pinned.some((m) => m.stale) ? (
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 rounded-full border border-amber-500/50 px-2 py-[3px] text-[11px] font-medium text-amber-500 transition-colors hover:bg-amber-500/10"
                        onClick={handleClearStalePinnedGateway}
                      >
                        <X className="h-3 w-3" />
                        {t('settings.pinnedModels.clearStale', {
                          count: pinned.filter((m) => m.stale).length,
                        })}
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <p className="text-tertiary/60 text-[11px]">{t('settings.pinnedModels.empty')}</p>
                )}

                {/* Add model buttons */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {allModels.length > 0 && (
                    <button
                      type="button"
                      className="text-tertiary inline-flex items-center gap-1 rounded-full border border-dashed border-[var(--border,#2a2a2a)] px-2 py-[3px] text-[11px] transition-colors hover:border-[var(--brand-border,rgba(13,148,136,0.25))] hover:bg-[var(--brand-bg,rgba(13,148,136,0.06))] hover:text-[var(--brand-light,#14b8a6)] disabled:cursor-not-allowed disabled:opacity-50"
                      disabled={catalogStatus !== 'ready'}
                      onClick={() => {
                        setShowModelPicker(true)
                        setModelSearch('')
                      }}
                    >
                      <Plus className="h-3 w-3" />
                      {t('settings.pinnedModels.addFromApi')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="text-tertiary inline-flex items-center gap-1 rounded-full border border-dashed border-[var(--border,#2a2a2a)] px-2 py-[3px] text-[11px] transition-colors hover:border-[var(--brand-border,rgba(13,148,136,0.25))] hover:bg-[var(--brand-bg,rgba(13,148,136,0.06))] hover:text-[var(--brand-light,#14b8a6)]"
                    onClick={() => {
                      setAddingManual(!addingManual)
                      setManualDraft('')
                    }}
                  >
                    <Plus className="h-3 w-3" />
                    {t('settings.pinnedModels.addManual')}
                  </button>
                </div>

                {/* Manual model input */}
                {addingManual && (
                  <div className="flex gap-1.5 duration-150 animate-in fade-in slide-in-from-top-1">
                    <BrandInput
                      value={manualDraft}
                      onChange={(e) => setManualDraft(e.target.value)}
                      placeholder={t('settings.modelManagement.newModelName')}
                      className="h-8 flex-1 text-[12px]"
                      autoFocus
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleAddManual()
                        if (e.key === 'Escape') setAddingManual(false)
                      }}
                    />
                    <BrandButton
                      variant="outline"
                      className="h-8 px-2 text-[11px]"
                      onClick={() => setAddingManual(false)}
                    >
                      {t('settings.modelManagement.cancel')}
                    </BrandButton>
                    <button
                      type="button"
                      className="inline-flex h-8 items-center gap-1 rounded-md px-2.5 text-[11px] font-medium text-white"
                      style={{ background: 'var(--brand, #0d9488)' }}
                      onClick={handleAddManual}
                    >
                      {t('settings.modelManagement.addModel')}
                    </button>
                  </div>
                )}
              </div>

              {/* Model Picker Dialog */}
              <BrandDialog
                open={showModelPicker && catalogStatus === 'ready'}
                onOpenChange={setShowModelPicker}
              >
                <BrandDialogContent className="!flex !max-h-[70vh] !w-[420px] !max-w-[420px] !flex-col !p-0">
                  <BrandDialogHeader>
                    <BrandDialogTitle className="!text-[13px]">
                      {t('settings.pinnedModels.dialogTitle')}
                    </BrandDialogTitle>
                    <BrandDialogClose className="text-tertiary hover:text-primary">
                      <X className="h-4 w-4" />
                    </BrandDialogClose>
                  </BrandDialogHeader>

                  <div className="border-b border-border px-4 py-2">
                    <div className="relative">
                      <Search className="text-tertiary absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2" />
                      <input
                        type="text"
                        value={modelSearch}
                        onChange={(e) => setModelSearch(e.target.value)}
                        placeholder={t('settings.pinnedModels.searchPlaceholder')}
                        className="flex w-full rounded-md border border-border bg-transparent py-1.5 pl-8 pr-3 text-[12px] focus-visible:border-[var(--brand-border,rgba(13,148,136,0.25))] focus-visible:outline-none"
                        autoFocus
                      />
                    </div>
                  </div>

                  <div className="flex-1 overflow-auto px-2 py-2">
                    {filteredUnpinned.length === 0 ? (
                      <div className="text-tertiary px-3 py-6 text-center text-[12px]">
                        {allModels.length === 0
                          ? t('settings.pinnedModels.noApiModels')
                          : t('settings.pinnedModels.noMatch')}
                      </div>
                    ) : (
                      <div className="space-y-0.5">
                        {filteredUnpinnedWithVision.map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left transition-colors hover:bg-muted"
                            onClick={() => {
                              if (catalogStatus !== 'ready') return
                              pinModel(LLM_GATEWAY_PROVIDER_TYPE, m.id)
                              setModelSearch('')
                            }}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-[12px] text-secondary">
                                  {m.name}
                                </span>
                                {m.hasVision ? (
                                  <Eye
                                    className="h-3 w-3 shrink-0 text-[var(--brand,#0d9488)]"
                                    aria-label={t('topbar.modelSwitcher.visionCapable')}
                                  />
                                ) : null}
                              </div>
                              <div className="text-tertiary truncate font-mono text-[10px]">
                                {m.id}
                              </div>
                            </div>
                            <Plus className="text-tertiary ml-2 h-3.5 w-3.5 shrink-0" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <BrandDialogFooter className="!min-h-0 !px-4 !py-2">
                    <p className="text-tertiary text-[10px]">
                      {t('settings.pinnedModels.dialogHint', { count: filteredUnpinned.length })}
                    </p>
                  </BrandDialogFooter>
                </BrandDialogContent>
              </BrandDialog>

              {/* Rate-limits status (credit-based quota) */}
              {(rateLimitsResult || rateLimitsError) && (
                <div className="space-y-2 rounded-md border border-border/60 bg-muted/20 p-2.5">
                  {rateLimitsError ? (
                    <p className="break-all text-[11px] text-red-500">{rateLimitsError}</p>
                  ) : rateLimitsResult ? (
                    <>
                      {/* Console-style grouped summary: headline + per-source
                          rows (see GatewayCreditPanel). */}
                      <GatewayCreditPanel result={rateLimitsResult} t={t} />
                      {/* Monthly claim prompt — only when the gateway hints a
                          claimable month; 'claimed'/'unknown'/missing hint
                          render nothing without touching balance display. */}
                      <MonthlyClaimPrompt
                        claim={rateLimitsResult.monthly_claim}
                        // Wrapped, not passed directly: `onClaimed` is invoked
                        // with no args today, but handing the function over raw
                        // means any future caller passing an argument would
                        // silently turn into `force = <that argument>`. Force
                        // explicitly — the balance just changed.
                        onClaimed={() => void handleFetchRateLimits(true)}
                        t={t}
                      />
                    </>
                  ) : null}
                </div>
              )}

              <div className="flex gap-2 pt-1">
                {sessionExpired ? (
                  // The session died — the only useful action is renewing it.
                  // Logging out would just discard a credential the user can
                  // restore by logging in again, so no logout button here.
                  <BrandButton
                    variant="primary"
                    className="h-8 flex-1 text-[11px]"
                    onClick={handleLogin}
                    disabled={isAuthRunning}
                  >
                    {t('settings.gateway.loginAgain')}
                  </BrandButton>
                ) : (
                  <>
                    <BrandButton
                      variant="outline"
                      className="h-8 flex-1 text-[11px]"
                      // Wrapped: as a raw `onClick` handler this would receive
                      // the click event as `force`, which happens to be truthy
                      // but only by accident. The Refresh button always wants
                      // fresh data, so say so.
                      onClick={() => void handleFetchRateLimits(true)}
                      disabled={rateLimitsLoading}
                    >
                      {rateLimitsLoading
                        ? t('settings.gatewayRateLimits.refreshing')
                        : t('settings.gatewayRateLimits.refresh')}
                    </BrandButton>
                    <BrandButton
                      variant="outline"
                      className="h-8 flex-1 text-[11px]"
                      onClick={handleLogout}
                    >
                      {t('settings.gateway.logout')}
                    </BrandButton>
                  </>
                )}
              </div>
            </>
          ) : (
            /* ── Inline login flow (no dialog) ── */
            <>
              {/* idle: show the login button */}
              {authState.status === 'idle' && (
                <button
                  type="button"
                  className="inline-flex w-full items-center justify-center gap-2 rounded-md px-3 py-2 text-[12px] font-medium text-white"
                  style={{ background: 'var(--brand, #0d9488)' }}
                  onClick={handleLogin}
                >
                  {sessionExpired ? t('settings.gateway.loginAgain') : t('settings.gateway.login')}
                </button>
              )}

              {/* requesting: creating session */}
              {authState.status === 'requesting' && (
                <div className="flex items-center justify-center gap-2 py-2 text-[12px] text-secondary">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t('settings.gateway.creatingSession')}
                </div>
              )}

              {/* waiting / polling: show user_code */}
              {(authState.status === 'waiting' || authState.status === 'polling') &&
                authState.userCode && (
                  <div className="space-y-3">
                    {/* User code */}
                    <div
                      className="rounded-lg border border-[var(--brand-border,rgba(13,148,136,0.25))] p-3 text-center"
                      style={{ background: 'var(--brand-bg, rgba(13,148,136,0.06))' }}
                    >
                      <p className="text-tertiary mb-1.5 text-[10px]">
                        {t('settings.gateway.enterCodeHint')}
                      </p>
                      <div className="flex items-center justify-center gap-2">
                        <span className="font-mono text-xl font-bold tracking-[0.15em] text-primary">
                          {authState.userCode}
                        </span>
                        <button
                          type="button"
                          onClick={handleCopyCode}
                          className="text-tertiary transition-colors hover:text-primary"
                          title={t('settings.gateway.copy')}
                        >
                          {copied ? (
                            <Check className="h-3.5 w-3.5 text-green-500" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Verification link (re-open if user missed it) */}
                    {authState.verificationUri && (
                      <a
                        href={buildAuthorizationUrl(
                          authState.verificationUri,
                          authState.userCode || undefined
                        )}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-[11px] font-medium text-white"
                        style={{ background: 'var(--brand, #0d9488)' }}
                      >
                        <ExternalLink className="h-3 w-3" />
                        {t('settings.gateway.openAuthPage')}
                      </a>
                    )}

                    {/* Polling status */}
                    {authState.status === 'polling' && (
                      <div className="text-tertiary flex items-center justify-center gap-1.5 text-[11px]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        {t('settings.gateway.waitingForAuth')}
                      </div>
                    )}
                  </div>
                )}

              {/* success */}
              {authState.status === 'success' && (
                <div className="flex items-center justify-center gap-2 py-2 text-[12px] font-medium text-green-500">
                  <CheckCircle2 className="h-5 w-5" />
                  {t('settings.gateway.loginSuccess')}
                </div>
              )}

              {/* error */}
              {authState.status === 'error' && (
                <div className="space-y-2">
                  <div className="flex items-start gap-2 py-1">
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-500" />
                    <div>
                      <p className="text-[12px] font-medium text-secondary">
                        {t('settings.gateway.loginFailed')}
                      </p>
                      <p className="text-[11px] text-secondary">{authState.error}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="inline-flex w-full items-center justify-center gap-2 rounded-md px-3 py-2 text-[12px] font-medium text-white"
                    style={{ background: 'var(--brand, #0d9488)' }}
                    onClick={() => {
                      setAuthState({ status: 'idle' })
                      handleLogin()
                    }}
                  >
                    {t('settings.gateway.retry')}
                  </button>
                </div>
              )}

              <p className="text-tertiary text-[10px]">{t('settings.gateway.authHint')}</p>
            </>
          )}
        </div>
      )}
    </div>
  )
}

// =============================================================================
// Main ProviderManager Component
// =============================================================================

export function ProviderManager() {
  const t = useT()
  const { customProviders } = useSettingsStore()
  const [expandedProvider, setExpandedProvider] = useState<LLMProviderType | null>(null)
  const [showNewProvider, setShowNewProvider] = useState(false)
  // Locale drives the category ordering (zh: Chinese providers first,
  // others: international first). Subscribed reactively.
  const locale = useI18nStore((s) => s.locale)

  // `customProviders` is intentionally listed as a dep even though
  // getProvidersByCategory() doesn't reference it directly — it reads from
  // the module-level DYNAMIC_PROVIDER_METAS map, which is updated whenever
  // the customProviders store slice changes.  Without this dep, the memo
  // would return a stale provider list and the UI wouldn't refresh when
  // users add/remove custom providers.
  const groupedProviders = useMemo(
    () => getProvidersByCategory(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [customProviders]
  )

  const toggleProvider = useCallback((type: LLMProviderType) => {
    setExpandedProvider((prev) => (prev === type ? null : type))
  }, [])

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <label className="text-sm font-medium text-secondary">
          {t('settings.providerManager.title')}
        </label>
        <button
          type="button"
          className="inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-[11px] font-medium text-white"
          style={{ background: 'var(--brand, #0d9488)' }}
          onClick={() => setShowNewProvider(true)}
        >
          <Plus className="h-3.5 w-3.5" />
          {t('settings.modelManagement.add')}
        </button>
      </div>

      {/* New Provider Form */}
      {showNewProvider && <NewProviderForm onClose={() => setShowNewProvider(false)} />}

      {/* LLM Gateway Card (坚果云 AI) */}
      {isLLMGatewayConfigured() && (
        <LLMGatewayCard
          isExpanded={expandedProvider === LLM_GATEWAY_PROVIDER_TYPE}
          onToggle={() => toggleProvider(LLM_GATEWAY_PROVIDER_TYPE)}
        />
      )}

      {/* Provider Cards by Category — order is locale-aware (Chinese
          providers first for zh users, international first otherwise).
          Subscribing to locale (not getState) so switching language
          re-renders the list immediately. */}
      {categoryOrderForLocale(locale).map((category) => {
        const providers = groupedProviders[category].filter(
          ({ type }) => type !== LLM_GATEWAY_PROVIDER_TYPE
        )
        // Hide empty groups entirely — including custom. Previously custom
        // was exempted, which rendered a lone "Custom" header with no cards
        // when the user hadn't added any custom provider yet.
        if (providers.length === 0) return null
        return (
          <div key={category} className="space-y-1">
            <div className="text-tertiary px-1 text-[11px] font-semibold uppercase tracking-wider">
              {t(`settings.categories.${category}` as const)}
            </div>
            {providers.map(({ type, meta }) => (
              <ProviderCard
                key={type}
                providerType={type}
                // Locale-aware display name for the Chinese-brand providers
                // (zh: original Chinese brand / others: company pinyin or English brand).
                // Falls back to the static meta.displayName for providers
                // without an i18n mapping (OpenAI, Anthropic, ...).
                displayName={localizedProviderName(t, type, meta.displayName)}
                website={meta.website}
                requiresExtension={meta.requiresExtension}
                isCustom={isCustomProviderType(type)}
                customProvider={
                  isCustomProviderType(type)
                    ? customProviders.find((p) => p.id === type)
                    : undefined
                }
                isExpanded={expandedProvider === type}
                onToggle={() => toggleProvider(type)}
              />
            ))}
          </div>
        )
      })}
    </div>
  )
}
