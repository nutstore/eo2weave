import dynamic from 'next/dynamic'
/**
 * ConversationView - pure conversation display and interaction.
 *
 * Components & logic are split into:
 *   - useConversationLogic  — store selectors, effects, handlers
 *   - useInitialMessage     — initial message send-on-mount
 *   - ConversationMessages   — message turn rendering
 *   - ConversationEmptyState — empty conversation placeholder
 *   - AgentDropdown          — agent selector dropdown
 *   - ThinkingDropdown       — thinking mode toggle
 *   - ContextUsageBar        — context window usage display
 */

import { useState, useEffect, useCallback, useRef, memo, useMemo } from 'react'
import { AlertTriangle, RefreshCw, WifiOff, KeyRound, Wallet, X } from 'lucide-react'
import { toast } from 'sonner'
import { useT, useLocale } from '@/i18n'
import { getNutstoreAIConsoleURL } from '@/lib/jianguoyun-ai-console'
import { resolveErrorBanner } from '@/lib/conversation-error-banner'
import { presentLlmError } from './llm-error'
import { ErrorBoundary } from '@/components/error/ErrorBoundary'
import { AgentRichInput, type AgentRichInputHandle } from './AgentRichInput'
import { ImageGenQuickChip } from './ImageGenQuickChip'
import { ImageGenDropdown, useHasImageModels } from './ImageGenDropdown'
import { ActiveTabIndicator } from './ActiveTabIndicator'
import { AgentModeSelect } from './AgentModeSelect'
import { DiskWritePolicySelect } from './DiskWritePolicySelect'
import { useConversationLogic } from './useConversationLogic'
import { useConversationStore } from '@/store/conversation.store'
import { useWorkspacePreferencesStore } from '@/store/workspace-preferences.store'
import { useConversationRuntimeStore } from '@/store/conversation-runtime.store'
import { isPotentiallyDynamicProviderType, getProviderConfig } from '@/agent/providers/types'
import { useSettingsStore } from '@/store/settings.store'
import { useExtensionStore } from '@/store/extension.store'
import { isMobileDeviceForExtension } from '@/lib/extension-distribution'
import type { FileMentionItem } from './FileMentionExtension'
import { useInitialMessage } from './useInitialMessage'
import { ConversationMessages } from './ConversationMessages'
import type { ConversationMessagesHandle } from './ConversationMessages'
import { VIRTUALIZATION_THRESHOLD } from '@/components/agent/virtualization-constants'
import { ConversationUsageBar } from './ConversationUsageBar'
import { ConversationEmptyState } from './ConversationEmptyState'
import { AgentDropdown } from './AgentDropdown'
import { ModelThinkingControls } from './ModelThinkingControls'
import { ContextUsageBar } from './ContextUsageBar'
import { PendingChangesStrip } from './PendingChangesStrip'
import { ScrollToBottomButton } from '@/components/agent/ScrollToBottomButton'
import type { VirtualAtBottomHub } from '@/components/agent/ScrollToBottomButton'
import { MessageNavBar } from './MessageNavBar'
import { AssetsPopover } from './AssetsPopover'
import { ProcessesPopover } from './ProcessesPopover'
import { ConversationActionContext } from './ConversationActionContext'
import { supportsImageInput } from '@/agent/llm/pi-ai-model-resolver'
import { VisionCapabilityIndicator } from './VisionCapabilityIndicator'
import { captureTab, isPageActionAvailable } from '@/agent/tools/page-action-bridge'
import { useAssetStore } from '@/store/asset.store'
import { useGatewayReloginStore } from '@/store/gateway-relogin.store'
import { PageScreenshotCropDialog } from './PageScreenshotCropDialog'
import { FlowCanvasPanel } from './FlowCanvasPanel'
import { BackgroundSubagentTasks } from './BackgroundSubagentTasks'
import { MonthlyClaimBanner } from './MonthlyClaimBanner'

/**
 * Memoized usage bar — the outer flex column re-renders while its scroll
 * container stays untouched, so without memo every scroll-follower update
 * would re-aggregate usage for the whole conversation.
 */
const MCPTaskCards = dynamic(() => import('@/components/mcp/MCPTaskCards'), { ssr: false })

const ConversationUsageBarMemo = memo(ConversationUsageBar)

interface ConversationViewProps {
  initialMessage?: string | null
  onInitialMessageConsumed?: () => void
  disabled?: boolean
  /** Open the file preview drawer with a pre-loaded blob (from AssetsPopover) */
  onPreviewAsset?: (fileName: string, blob: Blob) => void
}

/**
 * ConversationView must be rendered with `key={convId}` (WorkspaceLayout does
 * this) so a conversation switch fully remounts it: `isUserAtBottomRef` is
 * re-seeded to true and Virtuoso re-runs `initialTopMostItemIndex` (jump to
 * the latest turn). Without the remount, a stale at-bottom seed from the
 * previous conversation made followOutput skip the new conversation's latest
 * messages (issue #141).
 */
export function ConversationView({
  initialMessage,
  onInitialMessageConsumed,
  disabled = false,
  onPreviewAsset,
}: ConversationViewProps) {
  const t = useT()
  const diskWritePolicy = useWorkspacePreferencesStore((s) => s.diskWritePolicy)
  const setDiskWritePolicy = useWorkspacePreferencesStore((s) => s.setDiskWritePolicy)
  const [screenshotDataUrl, setScreenshotDataUrl] = useState<string | null>(null)
  const [isCapturingScreenshot, setIsCapturingScreenshot] = useState(false)
  // Monthly claim banner dismissal (session-only, in-memory; the no-store
  // contract forbids persisting the hint across sessions/months).
  const [monthlyClaimDismissed, setMonthlyClaimDismissed] = useState(false)
  const conversationMessagesRef = useRef<ConversationMessagesHandle>(null)
  const messagesAreaRef = useRef<HTMLDivElement>(null)
  const richInputRef = useRef<AgentRichInputHandle>(null)
  const modelName = useSettingsStore((s) => s.modelName)
  const providerType = useSettingsStore((s) => s.providerType)
  const modelCredentialStatus = useSettingsStore((s) => s.modelCredentialStatus)

  const logic = useConversationLogic()
  // Staged attachments make an otherwise-empty input sendable (plan A)
  const pendingAssetCount = useAssetStore((s) => s.pendingAssets.length)
  // Usable model (#82): provider + model selected. An expired gateway
  // credential KEEPS the input editable — the user may need to copy the
  // error message or re-login — only the send path blocks (toast).
  // A missing API key keeps the composer editable too (#84 review round 2):
  // the user may need to type/copy while recovering credentials, and the
  // send path still blocks. Only a missing provider/model disables the
  // editor. No hydration guard needed any more: `hasSelectableModel` no
  // longer reads `hasApiKey`, whose pre-hydration default caused the flash.
  const hasUsableModel = !!providerType && !!modelName
  // An unregistered dynamic provider (#87 — codex-oauth after extension
  // removal / auth revocation) keeps the persisted selection, so the
  // editor stays editable for copying errors — same treatment as an
  // expired gateway credential. Only the send path blocks (toast).
  const selectedProviderUnregistered = useMemo(() => {
    if (!hasUsableModel || !isPotentiallyDynamicProviderType(providerType)) return false
    return !getProviderConfig(providerType)
  }, [hasUsableModel, providerType])
  const hasSelectableModel = hasUsableModel || modelCredentialStatus === 'expired' || selectedProviderUnregistered
  // Single kind check — direct conversations hide project semantics (auto-apply)
  // and use the direct-chat placeholder copy.
  const isDirect = useConversationStore(
    (s) => !!s.activeConversationId && s.conversations.find((c) => c.id === s.activeConversationId)?.kind === 'direct'
  )

  // ── Issue #141: Virtuoso at-bottom listener hub ──
  // The hub object identity is stable for the component's lifetime, so wiring
  // the button to the virtualized at-bottom stream never re-renders
  // ConversationView. ConversationMessages writes the latest value through
  // the funnel on every `atBottomStateChange` and invokes registered
  // listeners; ScrollToBottomButton subscribes directly via the hub object.
  const virtualAtBottomHubRef = useRef<VirtualAtBottomHub>({ listeners: new Set(), lastAtBottom: null })
  const {
    hasInput, setInput, setMentionedAgentIds, inputResetToken, messagesEndRef, scrollContainerRef,
    isUserAtBottomRef,
    draftTextToRestore, onDraftRestored,
    allAgents, activeAgentId, setActiveAgent, createAgent, deleteAgent, mentionAgents,
    convId, activeMessages, sendScrollRequest,
    conversationError, dismissedError, activeContextWindowUsage,
    isProcessing, status, suggestedFollowUp, toolResults,
    hasApiKey, enableThinking, thinkingLevel, setEnableThinking, setThinkingLevel,
    agentMode, setAgentMode,
    sendMessage, handleSend, handleCancel,
    handleDeleteAgentLoop, handleEditAndResend, handleRegenerate,
  } = logic
  const lastActiveMessage = activeMessages.at(-1)
  const hasPersistedRetryError =
    !isProcessing && (lastActiveMessage?.kind === 'empty' || lastActiveMessage?.kind === 'error')
  const persistedRetryError =
    lastActiveMessage?.kind === 'error'
      ? lastActiveMessage.errorMessage || t('conversation.error.failed')
      : t('conversation.error.emptyTurn')

  // ── Retry handler for error banner: re-send the continue prompt to start a new loop ──
  // consumePendingAssets: false — the retry must not swallow the composer's
  // staged files (#307, same defect as the iteration-limit continue button).
  const handleRetry = useCallback(() => {
    if (!convId) return
    sendMessage('继续', { consumePendingAssets: false })
  }, [convId, sendMessage])

  const hasImageModels = useHasImageModels()
  const supportsVision = supportsImageInput(modelName, providerType || undefined)
  const canCaptureScreenshot = supportsVision && isPageActionAvailable()

  const handleCaptureScreenshot = useCallback(async () => {
    if (!canCaptureScreenshot || isCapturingScreenshot) return
    setIsCapturingScreenshot(true)
    try {
      const result = await captureTab('png')
      if (!result.ok || !result.dataUrl) {
        throw new Error(result.error || t('agent.pageScreenshot.captureFailed'))
      }
      setScreenshotDataUrl(result.dataUrl)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('agent.pageScreenshot.captureFailed'))
    } finally {
      setIsCapturingScreenshot(false)
    }
  }, [canCaptureScreenshot, isCapturingScreenshot, t])

  const handleScreenshotConfirm = useCallback((file: File) => {
    useAssetStore.getState().addFiles([file])
    setScreenshotDataUrl(null)
    richInputRef.current?.focus()
  }, [])

  // ── File search for # file mention ──
  // isComposing ref is toggled by AgentRichInput via onSetIsComposing callback
  const isComposingRef = useRef(false)
  const searchReqIdRef = useRef(0)
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const handleSearchFiles = useCallback(
    async (query: string): Promise<FileMentionItem[]> => {
      // Guard: skip search while IME is composing (pinyin letters should not trigger search)
      if (isComposingRef.current) return []
      const normalizedQuery = query.trim().toLowerCase()
      // Monotonic request ID — lets us discard stale results
      const reqId = ++searchReqIdRef.current

      const scoreItem = (path: string, name: string, isDirectory: boolean, q: string) => {
        const lowerPath = path.toLowerCase()
        const lowerName = name.toLowerCase()
        const firstSegment = lowerPath.split(/[\\/]/)[0] ?? ''
        const qLower = q.toLowerCase()
        const depth = lowerPath.split(/[\\/]/).length
        if (!qLower) {
          return [isDirectory ? 0 : 1, depth, lowerPath.length]
        }
        if (lowerName === qLower) return [0, depth, lowerPath.length]
        if (firstSegment === qLower) return [0.2, depth, lowerPath.length]
        if (lowerName.startsWith(qLower)) return [1, depth, lowerPath.length]
        if (firstSegment.startsWith(qLower)) return [1.2, depth, lowerPath.length]
        if (lowerPath.endsWith(`/${qLower}`) || lowerPath.endsWith(qLower)) return [2, depth, lowerPath.length]
        if (lowerName.includes(qLower)) return [3, depth, lowerPath.length]
        if (lowerPath.includes(qLower)) return [4, depth, lowerPath.length]
        return [100, depth, lowerPath.length]
      }

      const compareItems = (a: FileMentionItem, b: FileMentionItem, q: string) => {
        const sa = scoreItem(a.path, a.name, !!a.isDirectory, q)
        const sb = scoreItem(b.path, b.name, !!b.isDirectory, q)
        if (sa[0] !== sb[0]) return sa[0] - sb[0]
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
        if (sa[1] !== sb[1]) return sa[1] - sb[1]
        if (sa[2] !== sb[2]) return sa[2] - sb[2]
        return a.path.localeCompare(b.path)
      }

      const toItems = (paths: string[]): FileMentionItem[] =>
        paths.map((p) => {
          const name = p.includes('/') ? p.slice(p.lastIndexOf('/') + 1) : p
          const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : undefined
          const isDirectory = !name.includes('.')
          return { path: p, name, extension: ext, isDirectory }
        })

      try {
        // Use the shared local file path cache from folder-access.store.
        const { useFolderAccessStore } = await import('@/store/folder-access.store')
        let allPaths = await useFolderAccessStore.getState().ensureFilePaths()

        if (reqId !== searchReqIdRef.current) return []

        // Merge OPFS cachedPaths for pending files not yet on disk
        const { useOPFSStore } = await import('@/store/opfs.store')
        const opfsCached = useOPFSStore.getState().cachedPaths
        if (opfsCached.length > 0) {
          const existing = new Set(allPaths)
          const mergedPaths = [...allPaths]
          for (const p of opfsCached) {
            if (!existing.has(p)) mergedPaths.push(p)
          }
          allPaths = mergedPaths
        }

        if (reqId !== searchReqIdRef.current) return []

        if (!normalizedQuery) {
          return toItems(allPaths)
            .sort((a, b) => compareItems(a, b, normalizedQuery))
            .slice(0, 10)
        }

        const rootMatches = toItems(allPaths)
          .filter((item) => item.path.toLowerCase().split(/[\\/]/)[0] === normalizedQuery)
          .sort((a, b) => compareItems(a, b, normalizedQuery))
          .slice(0, 3)

        if (rootMatches.length > 0) {
          const rest = toItems(allPaths)
            .filter((item) => !rootMatches.some((m) => m.path === item.path))
            .filter((item) => item.path.toLowerCase().includes(normalizedQuery) || item.name.toLowerCase().includes(normalizedQuery))
            .sort((a, b) => compareItems(a, b, normalizedQuery))
            .slice(0, 7)
          return [...rootMatches, ...rest].slice(0, 10)
        }

        return toItems(allPaths)
          .filter((item) => item.path.toLowerCase().includes(normalizedQuery) || item.name.toLowerCase().includes(normalizedQuery))
          .sort((a, b) => compareItems(a, b, normalizedQuery))
          .slice(0, 10)
      } catch (err) {
        console.warn('[handleSearchFiles] error:', err)
        return []
      }
    },
    [],
  )

  /** Debounced wrapper — 200ms delay to avoid hammering search on every keystroke. */
  const debouncedSearchFiles = useCallback(
    (query: string): Promise<FileMentionItem[]> => {
      if (searchTimerRef.current) {
        clearTimeout(searchTimerRef.current)
      }
      return new Promise<FileMentionItem[]>((resolve) => {
        searchTimerRef.current = setTimeout(() => {
          handleSearchFiles(query).then(resolve)
        }, 200)
      })
    },
    [handleSearchFiles],
  )

  const setIsComposing = useCallback(
    (v: boolean) => { isComposingRef.current = v },
    [],
  )

  // ── Stable onChange for AgentRichInput ──
  const handleInputChange = useCallback(
    ({ text, mentionedAgentIds: ids }: { text: string; mentionedAgentIds: string[] }) => {
      setInput(text)
      setMentionedAgentIds(ids)
    },
    [setInput, setMentionedAgentIds],
  )

  // Cleanup debounce timer on unmount
  useEffect(() => {
    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current)
    }
  }, [])

  // The virtual/plain mode split is a stable binary for a given message count
  // (the count only crosses the threshold by appending messages, never in
  // place). Expose both literal forms so the JSX below picks the matching
  // branch of ScrollToBottomButton's discriminated-union props.
  const isConversationVirtualized = activeMessages.length > VIRTUALIZATION_THRESHOLD

  // ── Initial message handling ──
  useInitialMessage({
    initialMessage,
    convId,
    isRunning: logic.isRunning,
    sendMessage: logic.sendMessage,
    onConsumed: onInitialMessageConsumed,
  })

  // ── Auto-focus input on a fresh (empty) conversation ──
  // So clicking "new conversation" drops you straight into typing. Only focuses
  // empty conversations — never steals focus when switching back to an existing
  // thread that has a body of messages.
  useEffect(() => {
    if (!convId) return
    if (activeMessages.length > 0) return
    // Defer to next frame so the TipTap editor has mounted and can accept focus.
    const raf = requestAnimationFrame(() => richInputRef.current?.focus())
    return () => cancelAnimationFrame(raf)
  }, [convId, activeMessages.length])

  // ── Image quick chip: pre-fill an example prompt into the editor ──
  const handleChipPrefill = useCallback((text: string) => {
    richInputRef.current?.setText(text)
  }, [])

  // ── Quote a selected passage into the composer (issue #276) ──
  const handleInsertQuote = useCallback((lines: string[]) => {
    richInputRef.current?.insertQuote(lines)
  }, [])

  // ── Stable error handler for ErrorBoundary ──
  const handleErrorBoundaryError = useCallback(
    (error: Error) => {
      console.error('[ConversationView] Error:', error)
      if (convId) {
        useConversationRuntimeStore.getState().resetConversationState(convId)
      }
    },
    [convId],
  )

  // ── Re-focus input after sending ──
  const handleSendAndFocus = useCallback(async () => {
    await handleSend()
    // Defer focus to next frame so the editor has cleared its content
    requestAnimationFrame(() => richInputRef.current?.focus())
  }, [handleSend])

  // Memoize the context value to avoid unnecessary re-renders
  const actionContextValue = useMemo(
    () => ({ setInput, insertQuote: handleInsertQuote, sendMessage: logic.sendMessage }),
    [setInput, handleInsertQuote, logic.sendMessage]
  )

  return (
    <ConversationActionContext.Provider value={actionContextValue}>
    <ErrorBoundary
      onError={handleErrorBoundaryError}
    >
      <div className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-white dark:bg-neutral-950">
        {/* Cumulative token usage across all turns — rendered OUTSIDE the scroll
            container (NOT sticky inside it). Sticky inside the scroller only
            works while its parent block is in view; under virtual scrolling the
            bar lived in Virtuoso's Header and scrolled away with the content.
            Mounting it as a fixed row above the scroller keeps it pinned for
            both render paths. It is conditionally rendered (returns null when a
            conversation has no usage yet) and memoized so long-conversation
            streaming does not re-render it on every token. */}
        {activeMessages.length > 0 && <ConversationUsageBarMemo messages={activeMessages} />}

        {/* Messages area */}
        <div ref={messagesAreaRef} className="relative min-h-0 flex-1">
          <div ref={scrollContainerRef} className="custom-scrollbar absolute inset-0 overflow-y-auto">
          {activeMessages.length === 0 && !isProcessing ? (
            <ConversationEmptyState />
          ) : (
            <ConversationMessages
              ref={conversationMessagesRef}
              activeMessages={activeMessages}
              sendScrollRequest={sendScrollRequest}
              toolResults={toolResults}
              isProcessing={isProcessing}
              status={status}
              onDeleteAgentLoop={handleDeleteAgentLoop}
              onEditAndResend={handleEditAndResend}
              onRegenerate={handleRegenerate}
              onCancel={handleCancel}
              messagesEndRef={messagesEndRef}
              isUserAtBottomRef={isUserAtBottomRef}
              conversationId={convId}
              mentionAgents={mentionAgents}
              onSearchFiles={debouncedSearchFiles}
              onPreviewAsset={onPreviewAsset}
              virtualAtBottomHub={virtualAtBottomHubRef.current}
            />
          )}
        </div>

        {/* Scroll-to-bottom floating button — isolated component to avoid re-rendering ConversationView on scroll.
            Issue #141: in virtualized mode its visibility follows Virtuoso's atBottomStateChange
            (surfaced through the shared hub) and clicks delegate to the list handle (re-enabling
            followOutput and jumping to the true scroller bottom, footer included); the native
            geometry path stays for the plain renderer. */}
        <ScrollToBottomButton
          scrollContainerRef={scrollContainerRef}
          messagesEndRef={messagesEndRef}
          isUserAtBottomRef={isUserAtBottomRef}
          convId={convId ?? undefined}
          {...(isConversationVirtualized
            ? { isVirtualized: true as const, virtuosoRef: conversationMessagesRef, virtualAtBottomHub: virtualAtBottomHubRef.current }
            : { isVirtualized: false as const })}
        />

        {/* Assets popover — small trigger button, expands to show workspace assets */}
        <AssetsPopover convId={convId ?? undefined} onPreviewAsset={onPreviewAsset} />

        {/* Background processes popover — dev servers etc started via exec */}
        <ProcessesPopover />

        {/* Message navigation dots */}
        {activeMessages.length > 1 && (
          <MessageNavBar
            messagesHandle={conversationMessagesRef}
            scrollContainerRef={scrollContainerRef}
            messageCount={activeMessages.length}
          />
        )}

      </div>

        {(() => {
          // Issue #370: the banner can be manually dismissed. `dismissedError`
          // is subscribed through useActiveConversation, so clicking × hides
          // the banner immediately; it only hides the string it was clicked on,
          // and a new run starts with a clean marker (reset at run start).
          const bannerError = resolveErrorBanner({
            conversationError,
            persistedRetryError: !isProcessing && hasPersistedRetryError ? persistedRetryError : null,
            dismissedError,
          })
          if (!convId || !bannerError) return null
          return (
            <ConversationErrorBanner
              error={bannerError}
              onRetry={handleRetry}
              onDismiss={() =>
                useConversationRuntimeStore.getState().dismissConversationError(convId, bannerError)
              }
            />
          )
        })()}

        {/* Flow canvas panel — overlay, opened from the TopBar workflow button */}
        <FlowCanvasPanel conversationId={convId} />

        <div className="relative shrink-0 bg-white px-2 py-2 dark:bg-neutral-900 sm:px-4 sm:py-3">
          <div className="mx-auto flex max-w-3xl flex-col">
            {/* Keep progress in flow while task details float above the summary. */}
            <BackgroundSubagentTasks key={`background-${convId ?? 'new'}`} conversationId={convId} />
            <MCPTaskCards key={`${convId ?? 'new'}`} conversationId={convId ?? undefined} viewportRef={messagesAreaRef} />
            {/* Quick chip — shares the generate_image availability gate, so it
                only ever promises what the current provider can deliver. */}
            <ImageGenQuickChip onPrefill={handleChipPrefill} />
            {/* Side-panel mode: shows which tab the AI is currently reading.
                Renders null outside side-panel mode. */}
            <ActiveTabIndicator />
            {/* Pending changes: one line; details open in the right diff pane */}
            <PendingChangesStrip />
            {/* Monthly credit claim prompt (prototype: 签到领积分 card above
                the composer). Self-gates on the gateway's monthly_claim hint;
                renders nothing when not claimable. */}
            <MonthlyClaimBanner
              t={t}
              dismissed={monthlyClaimDismissed}
              onDismiss={() => setMonthlyClaimDismissed(true)}
              onReopen={() => setMonthlyClaimDismissed(false)}
              onClaimed={() => requestAnimationFrame(() => richInputRef.current?.focus())}
            />
            <div className="relative">
              <AgentRichInput
                ref={richInputRef}
                key={convId ?? 'new'}
                placeholder={
                  suggestedFollowUp ||
                  (isProcessing
                    ? t('conversation.input.placeholderQueuing')
                    : hasUsableModel
                      ? (isDirect
                          ? t('conversation.directChat.inputPlaceholder')
                          : t('conversation.input.placeholder'))
                      : hasApiKey
                        ? t('conversation.input.placeholderNoModel')
                        : t('conversation.input.placeholderNoKey'))
                }
                ariaLabel={t('conversation.input.ariaLabel')}
                disabled={!hasSelectableModel || disabled}
                resetToken={inputResetToken}
                initialText={draftTextToRestore ?? undefined}
                onDraftRestored={onDraftRestored}
                agents={mentionAgents}
                onSearchFiles={debouncedSearchFiles}
                onSetIsComposing={setIsComposing}
                isProcessing={isProcessing}
                onCancel={handleCancel}
                activeAgentId={activeAgentId}
                allAgents={allAgents}
                onSetActiveAgent={setActiveAgent}
                onCreateAgent={createAgent}
                onDeleteAgent={deleteAgent}
                onChange={handleInputChange}
                onSubmit={handleSendAndFocus}
                onSlashCommand={logic.handleSlashCommand}
                sendState={{
                  isProcessing,
                  // Plan A: staged attachments alone are a sendable payload
                  // (non-vision models fall back to OCR), so empty text must
                  // not disable the send button. With no usable model the
                  // send stays disabled (#82) — the expired-credential case
                  // keeps the input editable but still blocks sending (the
                  // send path toasts the re-auth prompt).
                  isSendDisabled: (!hasInput && !suggestedFollowUp && pendingAssetCount === 0) || !hasUsableModel || disabled,
                  onSend: handleSendAndFocus,
                  onCancel: handleCancel,
                  sendTitle: t('conversation.buttons.send'),
                  cancelTitle: t('conversation.buttons.stop'),
                }}
                leadingAccessory={(
                  <VisionCapabilityIndicator
                    modelName={modelName}
                    providerType={providerType}
                    canCapture={canCaptureScreenshot}
                    isCapturing={isCapturingScreenshot}
                    onCapture={() => void handleCaptureScreenshot()}
                  />
                )}
                beforeSendAccessory={(
                  <div className="flex w-full min-w-0 items-center gap-1">
                    {hasImageModels && <ImageGenDropdown compact />}
                    <ModelThinkingControls
                      enableThinking={enableThinking}
                      thinkingLevel={thinkingLevel}
                      setEnableThinking={setEnableThinking}
                      setThinkingLevel={setThinkingLevel}
                    />
                  </div>
                )}
              />
            </div>
          </div>

          {/* Compact toolbar row — single line on ALL viewports: pills scroll
              horizontally on narrow screens instead of wrapping into 3 rows. */}
          <div className="mx-auto mt-1.5 flex max-w-3xl items-center justify-between gap-1.5 sm:mt-2">
            <div className="flex flex-nowrap items-center gap-1.5 overflow-x-auto pt-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:gap-2 sm:overflow-visible">
              <AgentDropdown
                allAgents={allAgents}
                activeAgentId={activeAgentId}
                setActiveAgent={setActiveAgent}
                deleteAgent={deleteAgent}
              />
              <AgentModeSelect mode={agentMode} onModeChange={setAgentMode} />
              {!isDirect && (
                <DiskWritePolicySelect
                  diskWritePolicy={diskWritePolicy}
                  onDiskWritePolicyChange={setDiskWritePolicy}
                  disabled={disabled}
                />
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2 pl-1 sm:pl-0">
              <ContextUsageBar contextWindowUsage={activeContextWindowUsage} isProcessing={isProcessing} />
            </div>
          </div>
        </div>
      </div>

      {screenshotDataUrl && (
        <PageScreenshotCropDialog
          imageDataUrl={screenshotDataUrl}
          onConfirm={handleScreenshotConfirm}
          onCancel={() => setScreenshotDataUrl(null)}
        />
      )}

    </ErrorBoundary>
    </ConversationActionContext.Provider>
  )
}

// =============================================================================
// CodexErrorBanner — detects codex-oauth error codes and shows actionable UI
// =============================================================================

const CODEX_ERROR_PATTERNS: Array<{
  codes: string[]
  icon: typeof AlertTriangle
  color: 'red' | 'amber' | 'blue'
  getTitleKey: () => string
  getDescriptionKey: () => string
  action?: { labelKey: string; onClick: (store: ReturnType<typeof useExtensionStore.getState>) => void }
}> = [
  {
    codes: ['NOT_AUTHORIZED', 'REAUTH_REQUIRED'],
    icon: KeyRound,
    color: 'amber',
    getTitleKey: () => 'conversation.codex.error.authRequired',
    getDescriptionKey: () => 'conversation.codex.error.authRequiredDesc',
    action: {
      labelKey: 'conversation.codex.error.openExtension',
      onClick: (store) => store.openInstallGuide?.(),
    },
  },
  {
    codes: ['EXTENSION_UNAVAILABLE'],
    icon: WifiOff,
    color: 'amber',
    getTitleKey: () => 'conversation.codex.error.extensionRequired',
    getDescriptionKey: () => 'conversation.codex.error.extensionRequiredDesc',
    action: {
      labelKey: 'conversation.codex.error.installExtension',
      onClick: (store) => store.openInstallGuide?.(),
    },
  },
  {
    codes: ['UPSTREAM_RATE_LIMITED'],
    icon: RefreshCw,
    color: 'blue',
    getTitleKey: () => 'conversation.codex.error.rateLimited',
    getDescriptionKey: () => 'conversation.codex.error.rateLimitedDesc',
  },
  {
    codes: ['NETWORK_ERROR'],
    icon: WifiOff,
    color: 'red',
    getTitleKey: () => 'conversation.codex.error.networkError',
    getDescriptionKey: () => 'conversation.codex.error.networkErrorDesc',
  },
]

function parseErrorCode(errorMessage: string): string | null {
  // Error messages from the streaming bridge have format "[ERROR_CODE] message"
  const bracketMatch = errorMessage.match(/^\[([A-Z_]+)\]/)
  if (bracketMatch) return bracketMatch[1]

  // Exact-match known codes (no fuzzy matching — too many false positives)
  const exactMatch = [
    'EXTENSION_UNAVAILABLE', 'NOT_AUTHORIZED', 'REAUTH_REQUIRED',
    'UPSTREAM_RATE_LIMITED', 'UPSTREAM_SERVER_ERROR',
  ].find((code) => errorMessage.startsWith(code))
  if (exactMatch) return exactMatch

  return null
}

const colorClasses = {
  red: {
    border: 'border-red-200 dark:border-red-900/40',
    bg: 'bg-red-50 dark:bg-red-950/30',
    text: 'text-red-700 dark:text-red-300',
    mutedText: 'text-red-600 dark:text-red-400',
    icon: 'text-red-500 dark:text-red-400',
  },
  amber: {
    border: 'border-amber-200 dark:border-amber-800',
    bg: 'bg-amber-50 dark:bg-amber-950/30',
    text: 'text-amber-800 dark:text-amber-200',
    mutedText: 'text-amber-600 dark:text-amber-400',
    icon: 'text-amber-500 dark:text-amber-400',
  },
  blue: {
    border: 'border-blue-200 dark:border-blue-800',
    bg: 'bg-blue-50 dark:bg-blue-950/30',
    text: 'text-blue-800 dark:text-blue-200',
    mutedText: 'text-blue-600 dark:text-blue-400',
    icon: 'text-blue-500 dark:text-blue-400',
  },
}

/**
 * Error banner — shows Codex-specific actionable UI when the current provider
 * is codex-oauth and the error matches a known code.  For all other providers
 * (or unrecognised errors), shows a friendly classified message (localized
 * title + raw details behind a collapsible block) via presentLlmError.
 */
const ConversationErrorBanner = memo(function ConversationErrorBanner({
  error,
  onRetry,
  onDismiss,
}: {
  error: string
  onRetry?: () => void
  /** Hide the banner for this error (issue #370). */
  onDismiss?: () => void
}) {
  const t = useT()
  const locale = useLocale()[0]
  const providerType = useSettingsStore((s) => s.providerType)
  const isCodex = (providerType as string) === 'codex-oauth'

  const store = useExtensionStore.getState()

  // Only match Codex patterns when the active provider is codex-oauth.
  // GATEWAY_CREDENTIALS_EXPIRED is parsed for every provider — the prefix can
  // only be stamped by the llm-gateway fetch path, and the providerType at
  // render time may already have been switched.
  const errorCode = parseErrorCode(error)
  const pattern = errorCode && isCodex
    ? CODEX_ERROR_PATTERNS.find((p) => p.codes.includes(errorCode))
    : null

  // Gateway credential fully dead (401 + refresh ended 'expired'): the only
  // correct recovery is re-running the Device Code Flow, so offer the
  // Re-login entry instead of the generic continue-retry (issue #75). The
  // fetch layer only stamps this prefix on llm-gateway 401s where the
  // automatic refresh definitively expired — transient refresh failures
  // keep the generic presentation below.
  const isGatewayCredentialsExpired = errorCode === 'GATEWAY_CREDENTIALS_EXPIRED'
  // Gateway credential confirmed ABSENT (#172 finding 3): stamped by the
  // fetch layer (401 + refresh ended 'missing') and the dispatch gate (run
  // stopped before network). Same recovery as the expired card — the only
  // correct action is logging in — so reuse the identical card with a
  // not-logged-in title/message.
  const isGatewayCredentialsMissing = errorCode === 'GATEWAY_CREDENTIALS_MISSING'
  const isGatewayCredentialsCard = isGatewayCredentialsExpired || isGatewayCredentialsMissing
  // Gateway credit exhausted (429 + code "insufficient_credit", stamped by
  // the fetch layer): retrying can never succeed (retriable: false) — the
  // only recovery is topping up, so offer the Recharge entry instead of the
  // generic continue-retry. Distinguished from the SAME 429 carrying code
  // "rate_limited" (unsettled-request window), which keeps the generic
  // presentation.
  const isGatewayInsufficientCredit = errorCode === 'GATEWAY_INSUFFICIENT_CREDIT'
  if (isGatewayInsufficientCredit) {
    return (
      <div className="border-t border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900/40 dark:bg-amber-950/30 dark:text-amber-200">
        <div className="mx-auto max-w-3xl">
          <div className="flex items-start gap-2.5">
            <Wallet className="mt-0.5 h-4 w-4 shrink-0 text-amber-500 dark:text-amber-400" />
            <div className="min-w-0 flex-1">
              <p className="font-medium">
                {t('conversation.error.gatewayRechargeTitle')}
              </p>
              <p className="mt-0.5 text-amber-700 dark:text-amber-300">
                {error.replace(/^\[GATEWAY_INSUFFICIENT_CREDIT\]\s*/, '')}
              </p>
              <button
                type="button"
                onClick={() => {
                  window.open(getNutstoreAIConsoleURL(), '_blank', 'noopener,noreferrer')
                }}
                className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-amber-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-amber-700"
              >
                <Wallet className="h-3 w-3" />
                {t('conversation.error.gatewayRecharge')} →
              </button>
            </div>
            {onDismiss && (
              <button
                type="button"
                onClick={onDismiss}
                aria-label={t('conversation.error.dismiss')}
                className="shrink-0 self-start rounded-md p-1 text-current opacity-60 transition-opacity hover:opacity-100"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }
  if (isGatewayCredentialsCard) {
    return (
      <div className="border-t border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/40 dark:bg-red-950/30 dark:text-red-300">
        <div className="mx-auto max-w-3xl">
          <div className="flex items-start gap-2.5">
            <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-red-500 dark:text-red-400" />
            <div className="min-w-0 flex-1">
              <p className="font-medium">
                {isGatewayCredentialsMissing
                  ? t('conversation.error.gatewayLoginRequiredTitle')
                  : t('conversation.error.gatewayReloginTitle')}
              </p>
              <p className="mt-0.5 text-red-600 dark:text-red-400">
                {error.replace(/^\[GATEWAY_CREDENTIALS_(?:EXPIRED|MISSING)\]\s*/, '')}
              </p>
              <button
                type="button"
                onClick={() => {
                  // Login success only restores the credential — the failed
                  // turn is NOT auto-replayed (it may already have run tool
                  // actions with side effects); the user re-sends manually.
                  void useGatewayReloginStore.getState().start()
                }}
                className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-red-700"
              >
                <KeyRound className="h-3 w-3" />
                {t('conversation.error.gatewayRelogin')} →
              </button>
            </div>
            {onDismiss && (
              <button
                type="button"
                onClick={onDismiss}
                aria-label={t('conversation.error.dismiss')}
                className="shrink-0 self-start rounded-md p-1 text-current opacity-60 transition-opacity hover:opacity-100"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  // Fallback: friendly classified error banner for non-codex providers
  if (!pattern) {
    const presentation = presentLlmError(error, locale)
    return (
      <div className="border-t border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/40 dark:bg-red-950/30 dark:text-red-300">
        <div className="mx-auto max-w-3xl">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-500 dark:text-red-400" />
            <div className="min-w-0 flex-1">
              <p className="font-medium">{presentation.title}</p>
              {presentation.details && (
                <details className="mt-1">
                  <summary className="cursor-pointer select-none text-xs text-red-500 hover:text-red-600 dark:text-red-400/80 dark:hover:text-red-300">
                    {t('conversation.error.showDetails')}
                  </summary>
                  <p className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all pr-1 text-xs text-red-600 dark:text-red-400">
                    {presentation.details}
                  </p>
                </details>
              )}
              {onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-red-700"
                >
                  <RefreshCw className="h-3 w-3" />
                  {t('conversation.error.retry')} →
                </button>
              )}
            </div>
            {onDismiss && (
              <button
                type="button"
                onClick={onDismiss}
                aria-label={t('conversation.error.dismiss')}
                className="shrink-0 self-start rounded-md p-1 text-current opacity-60 transition-opacity hover:opacity-100"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  const Icon = pattern.icon
  const colors = colorClasses[pattern.color]

  return (
    <div className={`border-t ${colors.border} ${colors.bg} px-4 py-3 text-sm`}>
      <div className="mx-auto max-w-3xl">
        <div className="flex items-start gap-2.5">
          <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${colors.icon}`} />
          <div className="min-w-0 flex-1">
            <p className={`font-medium ${colors.text}`}>
              {t(pattern.getTitleKey())}
            </p>
            <p className={`mt-0.5 ${colors.mutedText}`}>
              {t(pattern.getDescriptionKey())}
            </p>
            {pattern.action && !isMobileDeviceForExtension() && (
              <button
                type="button"
                onClick={() => pattern.action!.onClick(store)}
                className={`mt-2 rounded-md px-3 py-1.5 text-xs font-medium text-white transition-colors ${
                  pattern.color === 'amber'
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : pattern.color === 'blue'
                      ? 'bg-blue-600 hover:bg-blue-700'
                      : 'bg-red-600 hover:bg-red-700'
                }`}
              >
                {t(pattern.action.labelKey)} →
              </button>
            )}
            {!pattern.action && onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-neutral-700 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-neutral-800"
              >
                <RefreshCw className="h-3 w-3" />
                {t('conversation.error.retry')} →
              </button>
            )}
          </div>
            {onDismiss && (
              <button
                type="button"
                onClick={onDismiss}
                aria-label={t('conversation.error.dismiss')}
                className="shrink-0 self-start rounded-md p-1 text-current opacity-60 transition-opacity hover:opacity-100"
              >
                <X className="h-4 w-4" />
              </button>
            )}
        </div>
      </div>
    </div>
  )
})
