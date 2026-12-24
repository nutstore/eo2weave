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
 *   - ContextUsageBar        — context window usage display
 */

import { useState, useEffect, useCallback, useRef, memo, useMemo } from 'react'
import { Icon, type IconName } from '@/components/icons/hgi'
import { toast } from 'sonner'
import { useT, useLocale } from '@/i18n'
import { getNutstoreAIConsoleJumpURL } from '@/lib/jianguoyun-ai-console'
import { resolveErrorBanner } from '@/lib/conversation-error-banner'
import { presentLlmError } from './llm-error'
import { ErrorBoundary } from '@/components/error/ErrorBoundary'
import { AgentRichInput, type AgentRichInputHandle } from './AgentRichInput'
import { ImageGenQuickChip } from './ImageGenQuickChip'
import { ImageGenDropdown, useHasImageModels } from './ImageGenDropdown'
import { ActiveTabIndicator } from './ActiveTabIndicator'
import { AgentModeSelect } from './AgentModeSelect'
import { DiskWritePolicySelect } from './DiskWritePolicySelect'
import { FolderSelector } from '@/components/layout/FolderSelector'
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
import { useComposerInsert } from './useComposerInsert'
import { ConversationMessages } from './ConversationMessages'
import type { ConversationMessagesHandle } from './ConversationMessages'
import { VIRTUALIZATION_THRESHOLD } from '@/components/agent/virtualization-constants'
import { ConversationEmptyState } from './ConversationEmptyState'
import { AgentDropdown } from './AgentDropdown'
import { ModelThinkingControls } from './ModelThinkingControls'
import { ContextUsageBar } from './ContextUsageBar'
import { PendingChangesStrip } from './PendingChangesStrip'
import { ScrollToBottomButton } from '@/components/agent/ScrollToBottomButton'
import type { VirtualAtBottomHub } from '@/components/agent/ScrollToBottomButton'
import { MessageNavBar } from './MessageNavBar'
import { ComposerContextBar } from './ComposerContextBar'
import { track } from '@/lib/analytics'
import { buildSummarizePagePrompt } from './summarize-page-prompt'
import { ConversationActionContext } from './ConversationActionContext'
import { ConversationUsageChip } from './ConversationUsageChip'
import { SEARCH_JUMP_MAX_AGE_MS, useSearchJumpStore } from '@/store/search-jump.store'
import { useMobile } from '@/components/mobile/useMobile'
import { supportsImageInput } from '@/agent/llm/pi-ai-model-resolver'
import { captureTab, isPageActionAvailable } from '@/agent/tools/page-action-bridge'
import { useAssetStore } from '@/store/asset.store'
import { useGatewayReloginStore } from '@/store/gateway-relogin.store'
import { PageScreenshotCropDialog } from './PageScreenshotCropDialog'
import { FlowCanvasPanel } from './FlowCanvasPanel'
import { BackgroundSubagentTasks } from './BackgroundSubagentTasks'
import { MonthlyClaimBanner } from './MonthlyClaimBanner'
import { CreditShortageBanner } from './CreditShortageBanner'
import { isDoubanUrl } from './douban-url'
import { useFollowedTab } from './useFollowedTab'
import { useGatewayCreditGate } from './useGatewayCreditGate'
import { ErrorActionCard, AlertGlyph } from './ErrorActionCard'

/**
 * Memoized usage bar — the outer flex column re-renders while its scroll
 * container stays untouched, so without memo every scroll-follower update
 * would re-aggregate usage for the whole conversation.
 */
const MCPTaskCards = dynamic(() => import('@/components/mcp/MCPTaskCards'), { ssr: false })

interface ConversationViewProps {
  initialMessage?: string | null
  onInitialMessageConsumed?: () => void
  disabled?: boolean
  /** Open the file preview drawer with a pre-loaded blob (from AssetsPopover) */
  onPreviewAsset?: (fileName: string, blob: Blob) => void
  /** Start a new conversation — surfaced in the composer's action row. */
  onNewConversation?: () => void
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
  onNewConversation,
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
  // The cost chip lives over the message area on wide viewports and in the top
  // bar below this breakpoint — same 1024px signal TopBar uses for its layout
  // branch, so exactly one of the two entries is ever mounted.
  const isMobile = useMobile()
  const richInputRef = useRef<AgentRichInputHandle>(null)
  const modelName = useSettingsStore((s) => s.modelName)
  const providerType = useSettingsStore((s) => s.providerType)
  const modelCredentialStatus = useSettingsStore((s) => s.modelCredentialStatus)

  // 豆瓣 onboarding gate: block asking until the monthly credits are claimed.
  // Scoped to 豆瓣 on purpose — the rule belongs to that site's onboarding, not
  // to a global credit policy (the global claim prompt is MonthlyClaimBanner).
  // The 豆瓣 onboarding follows the page the panel is CURRENTLY showing, not
  // the site it was launched on: switching tabs must add or remove the block.
  const followedTab = useFollowedTab()
  const isDouban = isDoubanUrl(followedTab?.url)
  const doubanGate = useGatewayCreditGate()
  const doubanGated = isDouban && doubanGate.gated

  const logic = useConversationLogic()
  // Sidebar root-row "reference in chat": inserts a `#rootName` chip into the
  // composer (no prompt text is prefilled). Scoped to this conversation so a
  // pending request never lands on a different composer after a switch.
  // Placed after useConversationLogic because it consumes logic.convId.
  useComposerInsert(richInputRef, logic.convId)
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
  const hasSelectableModel =
    hasUsableModel || modelCredentialStatus === 'expired' || selectedProviderUnregistered
  // Single kind check — direct conversations hide project semantics (auto-apply)
  // and use the direct-chat placeholder copy.
  const isDirect = useConversationStore(
    (s) =>
      !!s.activeConversationId &&
      s.conversations.find((c) => c.id === s.activeConversationId)?.kind === 'direct'
  )

  // ── Issue #141: Virtuoso at-bottom listener hub ──
  // The hub object identity is stable for the component's lifetime, so wiring
  // the button to the virtualized at-bottom stream never re-renders
  // ConversationView. ConversationMessages writes the latest value through
  // the funnel on every `atBottomStateChange` and invokes registered
  // listeners; ScrollToBottomButton subscribes directly via the hub object.
  const virtualAtBottomHubRef = useRef<VirtualAtBottomHub>({
    listeners: new Set(),
    lastAtBottom: null,
  })
  const {
    hasInput,
    setInput,
    setMentionedAgentIds,
    inputResetToken,
    messagesEndRef,
    scrollContainerRef,
    isUserAtBottomRef,
    draftTextToRestore,
    onDraftRestored,
    allAgents,
    activeAgentId,
    setActiveAgent,
    createAgent,
    deleteAgent,
    mentionAgents,
    convId,
    activeMessages,
    sendScrollRequest,
    conversationError,
    dismissedError,
    activeContextWindowUsage,
    isProcessing,
    status,
    suggestedFollowUps,
    toolResults,
    hasApiKey,
    enableThinking,
    thinkingLevel,
    setEnableThinking,
    setThinkingLevel,
    agentMode,
    setAgentMode,
    sendMessage,
    handleSend,
    handleCancel,
    handleDeleteAgentLoop,
    handleEditAndResend,
    handleRegenerate,
  } = logic

  // Global search jump: the search pane writes a target, and we apply it once
  // this conversation's transcript is loaded. WorkspaceLayout renders this view
  // with key={convId}, so a cross-conversation jump remounts us and the effect
  // runs against the freshly loaded transcript.
  const searchJumpTarget = useSearchJumpStore((s) => s.target)
  const clearSearchJump = useSearchJumpStore((s) => s.clearJump)
  useEffect(() => {
    if (!searchJumpTarget) return
    // A jump whose navigation never landed (failed route, slow load, closed
    // view) must not fire on a much later conversation switch.
    if (Date.now() - searchJumpTarget.createdAt > SEARCH_JUMP_MAX_AGE_MS) {
      clearSearchJump()
      return
    }
    if (searchJumpTarget.conversationId !== convId) return
    // Nothing loaded yet — wait for the transcript instead of clearing the
    // request (a cross-conversation jump always starts here).
    if (activeMessages.length === 0) return
    const handle = conversationMessagesRef.current
    if (!handle) return
    const ok = handle.scrollToMessageId(searchJumpTarget.messageId, searchJumpTarget.timestamp)
    if (ok) {
      clearSearchJump()
      return
    }
    // Transcript is loaded and the message is not in it (compressed away, or
    // deleted): drop the request so it cannot fire on a later conversation.
    clearSearchJump()
  }, [searchJumpTarget, convId, activeMessages, clearSearchJump])
  // Follow-up chips slide-in: suggestions appear ~1.2s after a turn finishes
  // (readable-answer-first), reset per conversation so switching tabs never
  // replays the animation for stale suggestions.
  const [chipsVisible, setChipsVisible] = useState(false)
  const chipsConvRef = useRef<string | null>(null)
  const chipsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (chipsTimerRef.current) {
      clearTimeout(chipsTimerRef.current)
      chipsTimerRef.current = null
    }
    const convChanged = chipsConvRef.current !== (convId ?? null)
    chipsConvRef.current = convId ?? null
    if (suggestedFollowUps && suggestedFollowUps.length > 0 && status === 'idle') {
      // Suggestions already sitting on this conversation when the view mounts
      // (e.g. switching back to it): show immediately. The 1.2s reveal delay
      // exists only for FRESH suggestions landing right after a turn, so the
      // user can read the answer first — pre-existing ones don't need it.
      if (convChanged) {
        setChipsVisible(true)
        return undefined
      }
      chipsTimerRef.current = setTimeout(() => {
        setChipsVisible(true)
        // The chips live in the scroll area now, so revealing them grows the
        // content below the last turn. Issue #468: when the user never
        // scrolled during the run, the completion positioning has already
        // rested the viewport at the answer's first line — do NOT re-pin to
        // the bottom (that would undo it and land at the answer's end).
        // When the user HAS scrolled up to read history, leave their
        // position alone (unchanged behaviour).
        if (!conversationMessagesRef.current?.hasRunScrollIntent()) {
          requestAnimationFrame(() => {
            conversationMessagesRef.current?.settleAtAnswerStart()
          })
        }
      }, 1200)
      return () => {
        if (chipsTimerRef.current) {
          clearTimeout(chipsTimerRef.current)
          chipsTimerRef.current = null
        }
      }
    }
    setChipsVisible(false)
    return undefined
  }, [suggestedFollowUps, status, convId])
  useEffect(
    () => () => {
      if (chipsTimerRef.current) clearTimeout(chipsTimerRef.current)
    },
    []
  )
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
    sendMessage('继续', { consumePendingAssets: false, isResume: true })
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

  const handleSearchFiles = useCallback(async (query: string): Promise<FileMentionItem[]> => {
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
      if (lowerPath.endsWith(`/${qLower}`) || lowerPath.endsWith(qLower))
        return [2, depth, lowerPath.length]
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
          .filter(
            (item) =>
              item.path.toLowerCase().includes(normalizedQuery) ||
              item.name.toLowerCase().includes(normalizedQuery)
          )
          .sort((a, b) => compareItems(a, b, normalizedQuery))
          .slice(0, 7)
        return [...rootMatches, ...rest].slice(0, 10)
      }

      return toItems(allPaths)
        .filter(
          (item) =>
            item.path.toLowerCase().includes(normalizedQuery) ||
            item.name.toLowerCase().includes(normalizedQuery)
        )
        .sort((a, b) => compareItems(a, b, normalizedQuery))
        .slice(0, 10)
    } catch (err) {
      console.warn('[handleSearchFiles] error:', err)
      return []
    }
  }, [])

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
    [handleSearchFiles]
  )

  const setIsComposing = useCallback((v: boolean) => {
    isComposingRef.current = v
  }, [])

  // ── Stable onChange for AgentRichInput ──
  const handleInputChange = useCallback(
    ({ text, mentionedAgentIds: ids }: { text: string; mentionedAgentIds: string[] }) => {
      setInput(text)
      setMentionedAgentIds(ids)
    },
    [setInput, setMentionedAgentIds]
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

  // ── Follow-up chips: click = send immediately (Doubao/ChatGPT pattern) ──
  // Chips share the composer's send path; clear them optimistically so
  // double-clicks cannot double-send.
  const handlePickFollowUp = useCallback(
    (suggestion: string) => {
      setChipsVisible(false)
      void sendMessage(suggestion, {
        agentOverrideId: null,
        onInputRejected: (text) => setInput(text),
      })
    },
    [sendMessage, setInput]
  )

  // ── Summarize the page the side panel is following ──
  // Sends a prompt instead of prefilling: the button sits in the composer's
  // action row, so a click means "do it", not "start editing this". The page
  // body is deliberately NOT inlined — the agent reads it with
  // page_text_content, which keeps the message small and lets it retry.
  const handleSummarizePage = useCallback(
    (page: { title: string | null; selectedText: string | null }) => {
      void sendMessage(buildSummarizePagePrompt(page), { consumePendingAssets: false })
    },
    [sendMessage]
  )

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
    [convId]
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
      <ErrorBoundary onError={handleErrorBoundaryError}>
        <div className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-white dark:bg-neutral-950">
          {/* Messages area. `relative` anchors two things: the scroll container
            that fills it, and the cumulative-usage chip pinned to its top-right
            corner. The chip needs a right-hand gutter to sit in — the centered
            message column (`mx-auto max-w-3xl`) leaves one on wide viewports,
            but in the side panel the column fills the container and the chip
            covered the transcript. So the chip is wide-viewport only; below
            this breakpoint the top bar carries the same entry. */}
          <div ref={messagesAreaRef} className="relative min-h-0 flex-1">
            <div
              ref={scrollContainerRef}
              className="custom-scrollbar absolute inset-0 overflow-y-auto"
            >
              {activeMessages.length === 0 && !isProcessing ? (
                <ConversationEmptyState
                  isDouban={isDouban}
                  doubanGated={doubanGated}
                  onPickQuestion={handlePickFollowUp}
                />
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
                  suggestedFollowUps={chipsVisible ? suggestedFollowUps : undefined}
                  onPickFollowUp={handlePickFollowUp}
                />
              )}
            </div>

            {/* Wide viewports only: below 1024px the top bar shows the same entry
            instead (see TopBar's narrow branch). */}
            {!isMobile && <ConversationUsageChip />}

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
                ? {
                    isVirtualized: true as const,
                    virtuosoRef: conversationMessagesRef,
                    virtualAtBottomHub: virtualAtBottomHubRef.current,
                  }
                : { isVirtualized: false as const })}
            />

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
              persistedRetryError:
                !isProcessing && hasPersistedRetryError ? persistedRetryError : null,
              dismissedError,
            })
            if (!convId || !bannerError) return null
            return (
              <ConversationErrorBanner
                error={bannerError}
                onRetry={handleRetry}
                onDismiss={() =>
                  useConversationRuntimeStore
                    .getState()
                    .dismissConversationError(convId, bannerError)
                }
              />
            )
          })()}

          {/* Flow canvas panel — overlay, opened from the TopBar workflow button */}
          <FlowCanvasPanel conversationId={convId} />

          <div className="relative shrink-0 bg-white px-2 py-2 dark:bg-neutral-900 sm:px-4 sm:py-3">
            <div className="mx-auto flex max-w-3xl flex-col">
              {/* Keep progress in flow while task details float above the summary. */}
              <BackgroundSubagentTasks
                key={`background-${convId ?? 'new'}`}
                conversationId={convId}
              />
              <MCPTaskCards
                key={`${convId ?? 'new'}`}
                conversationId={convId ?? undefined}
                viewportRef={messagesAreaRef}
              />
              {/* Quick chip — shares the generate_image availability gate, so it
                only ever promises what the current provider can deliver. Moved
                into the composer's context row: it belongs with the other
                composer-attached controls, not on a line of its own. */}
              {/* Pending changes: one line; details open in the right diff pane */}
              <PendingChangesStrip />
              {/* Proactive low-balance warning (prototype: 即将用尽 card).
                Self-queries rate-limits at mount, on tab-visible edges, on
                credential changes and when any agent run finishes (also
                runs in switched-out conversations); hidden at 0 credit —
                the failed request surfaces the post-failure card instead.
                Dismissal is session-scoped (module store): closing it
                hides the card across conversation switches until a page
                reload or until the balance recovers/zeroes. */}
              <CreditShortageBanner t={t} />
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
              {/* Composer-attached controls, as ONE row: the page chip on the
                left, the action cluster on the right. They belong to the
                input, so they sit AFTER the banners and stay glued to it. */}
              <ComposerContextBar
                leading={
                  <>
                    <ActiveTabIndicator inline onSummarize={handleSummarizePage} />
                    <ImageGenQuickChip onPrefill={handleChipPrefill} />
                  </>
                }
                convId={convId ?? undefined}
                onPreviewAsset={onPreviewAsset}
                onNewConversation={onNewConversation}
              />
              <div className="relative">
                <AgentRichInput
                  ref={richInputRef}
                  key={convId ?? 'new'}
                  placeholder={
                    isProcessing
                      ? t('conversation.input.placeholderQueuing')
                      : doubanGated
                        ? t('conversation.empty.doubanStarters.gatedPlaceholder')
                        : hasUsableModel
                          ? isDirect
                            ? t('conversation.directChat.inputPlaceholder')
                            : t('conversation.input.placeholder')
                          : hasApiKey
                            ? t('conversation.input.placeholderNoModel')
                            : t('conversation.input.placeholderNoKey')
                  }
                  ariaLabel={t('conversation.input.ariaLabel')}
                  disabled={!hasSelectableModel || disabled || doubanGated}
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
                    isSendDisabled:
                      (!hasInput && pendingAssetCount === 0) ||
                      !hasUsableModel ||
                      disabled ||
                      doubanGated,
                    onSend: handleSendAndFocus,
                    onCancel: handleCancel,
                    sendTitle: t('conversation.buttons.send'),
                    cancelTitle: t('conversation.buttons.stop'),
                  }}
                  onCapturePage={
                    canCaptureScreenshot ? () => void handleCaptureScreenshot() : undefined
                  }
                  beforeSendAccessory={
                    <div className="flex min-w-0 items-center gap-0.5">
                      {/* Prototype order inside compose-right: context ring →
                        model selector → send. The ring is prepended there, so
                        it sits to the LEFT of the model selector, and the whole
                        group hugs the send button — no `w-full`, which would
                        spread the three controls across the row. */}
                      <ContextUsageBar
                        contextWindowUsage={activeContextWindowUsage}
                        isProcessing={isProcessing}
                      />
                      {hasImageModels && <ImageGenDropdown compact />}
                      <ModelThinkingControls
                        enableThinking={enableThinking}
                        thinkingLevel={thinkingLevel}
                        setEnableThinking={setEnableThinking}
                        setThinkingLevel={setThinkingLevel}
                        showVisionBadge
                      />
                    </div>
                  }
                  footerPills={
                    <>
                      {/* Run-configuration pills sit in the composer's attached
                        footer tray. Authorized folders sit left of the agent
                        pill — the "what can it read / who does it run as" pair.
                        Direct chats have no folder semantics, so it is omitted. */}
                      {!isDirect && <FolderSelector />}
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
                    </>
                  }
                />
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
  icon: IconName
  color: 'red' | 'amber' | 'blue'
  getTitleKey: () => string
  getDescriptionKey: () => string
  action?: {
    labelKey: string
    onClick: (store: ReturnType<typeof useExtensionStore.getState>) => void
  }
}> = [
  {
    codes: ['NOT_AUTHORIZED', 'REAUTH_REQUIRED'],
    icon: 'lockKey',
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
    icon: 'wifiOff',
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
    icon: 'refresh',
    color: 'blue',
    getTitleKey: () => 'conversation.codex.error.rateLimited',
    getDescriptionKey: () => 'conversation.codex.error.rateLimitedDesc',
  },
  {
    codes: ['NETWORK_ERROR'],
    icon: 'wifiOff',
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
    'EXTENSION_UNAVAILABLE',
    'NOT_AUTHORIZED',
    'REAUTH_REQUIRED',
    'UPSTREAM_RATE_LIMITED',
    'UPSTREAM_SERVER_ERROR',
  ].find((code) => errorMessage.startsWith(code))
  if (exactMatch) return exactMatch

  return null
}

// Error tone tiles/glyph colors now live in ErrorActionCard (TONE_TILE /
// TONE_GLYPH); per-pattern color only picks the tile tone.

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
  const pattern =
    errorCode && isCodex ? CODEX_ERROR_PATTERNS.find((p) => p.codes.includes(errorCode)) : null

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
  // The plan's `empty` variant. This card IS the "积分不足" notice, and it only
  // ever renders from a failed request — mounting the banner with this error
  // code is "the notice was actually shown", so one report per mount.
  const reportedEmptyCredit = useRef(false)
  useEffect(() => {
    if (!isGatewayInsufficientCredit || reportedEmptyCredit.current) return
    reportedEmptyCredit.current = true
    track('eo2weave_credit_notice', { notice_type: 'empty' })
  }, [isGatewayInsufficientCredit])
  if (isGatewayInsufficientCredit) {
    return (
      // Prototype's "积分不足" card via the shared card shell: amber tile,
      // gray border, green console-link CTA. The copy explains the request
      // did NOT complete — this only ever renders from a failed request.
      <ErrorActionCard
        tone="amber"
        icon={<AlertGlyph className="h-5 w-5" />}
        title={t('conversation.error.gatewayRechargeTitle')}
        actionLabel={t('conversation.error.gatewayRecharge')}
        onAction={() => {
          track('eo2weave_credit_notice_btn', { notice_type: 'empty' })
          window.open(getNutstoreAIConsoleJumpURL(), '_blank', 'noopener,noreferrer')
        }}
        onDismiss={onDismiss}
        dismissLabel={t('conversation.error.dismiss')}
      >
        <p className="m-0 break-all">{error.replace(/^\[GATEWAY_INSUFFICIENT_CREDIT\]\s*/, '')}</p>
      </ErrorActionCard>
    )
  }
  if (isGatewayCredentialsCard) {
    return (
      <ErrorActionCard
        tone="red"
        icon={<Icon name="lockKey" className="h-5 w-5" />}
        title={
          isGatewayCredentialsMissing
            ? t('conversation.error.gatewayLoginRequiredTitle')
            : t('conversation.error.gatewayReloginTitle')
        }
        actionLabel={t('conversation.error.gatewayRelogin')}
        onAction={() => {
          // Login success only restores the credential — the failed
          // turn is NOT auto-replayed (it may already have run tool
          // actions with side effects); the user re-sends manually.
          void useGatewayReloginStore.getState().start()
        }}
        onDismiss={onDismiss}
        dismissLabel={t('conversation.error.dismiss')}
      >
        <p className="m-0 break-all">
          {error.replace(/^\[GATEWAY_CREDENTIALS_(?:EXPIRED|MISSING)\]\s*/, '')}
        </p>
      </ErrorActionCard>
    )
  }

  // Fallback: friendly classified error card for non-codex providers
  if (!pattern) {
    const presentation = presentLlmError(error, locale)
    return (
      <ErrorActionCard
        tone="red"
        icon={<Icon name="warning" className="h-5 w-5" />}
        title={presentation.title}
        actionLabel={onRetry ? t('conversation.error.retry') : undefined}
        onAction={onRetry ?? undefined}
        onDismiss={onDismiss}
        dismissLabel={t('conversation.error.dismiss')}
      >
        {presentation.details && (
          <details className="mt-1">
            <summary className="cursor-pointer select-none text-xs opacity-80 hover:opacity-100">
              {t('conversation.error.showDetails')}
            </summary>
            <p className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all pr-1 text-xs">
              {presentation.details}
            </p>
          </details>
        )}
      </ErrorActionCard>
    )
  }

  const patternIcon = pattern.icon
  const hasPatternAction = !!pattern.action && !isMobileDeviceForExtension()
  return (
    <ErrorActionCard
      tone={pattern.color}
      icon={<Icon name={patternIcon} className="h-5 w-5" />}
      title={t(pattern.getTitleKey())}
      actionLabel={
        hasPatternAction
          ? t(pattern.action!.labelKey)
          : onRetry
            ? t('conversation.error.retry')
            : undefined
      }
      onAction={hasPatternAction ? () => pattern.action!.onClick(store) : (onRetry ?? undefined)}
      onDismiss={onDismiss}
      dismissLabel={t('conversation.error.dismiss')}
    >
      <p className="m-0">{t(pattern.getDescriptionKey())}</p>
    </ErrorActionCard>
  )
})
