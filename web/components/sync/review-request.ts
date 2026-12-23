import { isCredentialPending } from '@/agent/providers/credential-state'
import { createUserMessage } from '@/agent/message-types'
import { useAgentStore } from '@/store/agent.store'
import { useConversationStore } from '@/store/conversation.store'
import { useSettingsStore } from '@/store/settings.store'
import { getActiveConversation } from '@/store/conversation-context.store'
import { isImageFile, readFileFromOPFS } from '@/opfs'
import type { FileChange } from '@/opfs/types/opfs-types'
import { buildCommitSummaryDiffSections } from '@/workers/commit-summary-worker-manager'

// Error message keys for i18n - these are translated at the call site
export const ReviewErrorKey = {
  NO_ACTIVE_WORKSPACE: 'noActiveWorkspace',
  NO_CHANGES_TO_REVIEW: 'noChangesToReview',
  PLEASE_CONFIGURE_API_KEY: 'pleaseConfigureApiKey',
  CONVERSATION_RUNNING: 'conversationRunningPleaseWait',
} as const

function buildReviewPrompt(
  changeCount: number,
  changesText: string,
  diffSections: string[]
): string {
  return [
    'Please review the following code/file changes.',
    'Output requirements:',
    '1) Findings first, ordered by severity (High/Medium/Low).',
    '2) For each finding, include file path and concrete reason.',
    '3) Then provide a short fix plan.',
    '4) If no major issue, explicitly say "No blocking issues found".',
    '5) Keep it concise and avoid repeating raw diff.',
    '',
    `Changed files: ${changeCount}`,
    changesText,
    '',
    ...(diffSections.length > 0
      ? ['Key diff snippets:', diffSections.join('\n\n')]
      : ['Key diff snippets:', '[diff unavailable; review from file list only]']),
  ].join('\n')
}

async function buildReviewMessage(changes: FileChange[]): Promise<string> {
  const activeConversation = await getActiveConversation()
  if (!activeConversation) {
    throw new Error(ReviewErrorKey.NO_ACTIVE_WORKSPACE)
  }

  const { conversation, conversationId } = activeConversation

  const changesText = changes
    .slice(0, 30)
    .map((c) => `- ${c.type}: ${c.path}`)
    .join('\n')

  const diffInputs: Array<{
    path: string
    beforeText: string
    afterText: string
    isBinary?: boolean
  }> = []

  for (const change of changes.slice(0, 10)) {
    if (isImageFile(change.path)) {
      diffInputs.push({
        path: change.path,
        beforeText: '',
        afterText: '',
        isBinary: true,
      })
      continue
    }

    let beforeText = ''
    let afterText = ''
    if (change.type !== 'add') {
      try {
        const result = await conversation.readFile(change.path, undefined, {
          policy: 'prefer_native',
        })
        if (result.source === 'native' && typeof result.content === 'string') {
          beforeText = result.content
        }
      } catch {
        // A missing native baseline still permits review of the pending version.
      }
    }
    if (change.type !== 'delete') {
      const text = await readFileFromOPFS(conversationId, change.path)
      afterText = text ?? ''
    }

    diffInputs.push({
      path: change.path,
      beforeText,
      afterText,
    })
  }

  let diffSections: string[] = []
  try {
    diffSections = await buildCommitSummaryDiffSections(diffInputs, {
      timeoutMs: 2500,
      maxOutputLines: 110,
      contextLines: 2,
      maxNoChangeLines: 20,
    })
  } catch {
    diffSections = []
  }

  return buildReviewPrompt(changes.length, changesText, diffSections)
}

export async function sendChangeReviewToConversation(changes: FileChange[]): Promise<void> {
  if (changes.length === 0) {
    throw new Error(ReviewErrorKey.NO_CHANGES_TO_REVIEW)
  }

  const settings = useSettingsStore.getState()
  // Only a COMPLETED check can say the credential is missing: before that the
  // store reports `hasApiKey: false` merely because nothing has resolved yet,
  // and "send changes for review" fired from a fresh tab would tell the user to
  // configure a key they already have (#277).
  if (
    settings.hasApiKeyLoaded &&
    !settings.hasApiKey &&
    !isCredentialPending(settings.providerType)
  ) {
    throw new Error(ReviewErrorKey.PLEASE_CONFIGURE_API_KEY)
  }

  const conversationStore = useConversationStore.getState()
  const { directoryHandle } = useAgentStore.getState()

  let targetConvId = conversationStore.activeConversationId
  if (!targetConvId) {
    const conv = conversationStore.createNew('Change Review')
    targetConvId = conv.id
    await conversationStore.setActive(targetConvId)
  }

  if (conversationStore.isConversationRunning(targetConvId)) {
    throw new Error(ReviewErrorKey.CONVERSATION_RUNNING)
  }

  const reviewMessage = await buildReviewMessage(changes)
  const userMessage = createUserMessage(reviewMessage)
  const currentConv = useConversationStore
    .getState()
    .conversations.find((c) => c.id === targetConvId)
  const currentMessages = currentConv ? [...currentConv.messages, userMessage] : [userMessage]
  conversationStore.updateMessages(targetConvId, currentMessages)

  await conversationStore.runAgent(
    targetConvId,
    settings.providerType,
    settings.modelName,
    settings.maxTokens,
    directoryHandle
  )
}

export interface InlineCommentForReview {
  path: string
  side: 'original' | 'modified'
  startLine: number
  endLine: number
  text: string
}

/**
 * Send inline diff comments to the agent as one user message.
 *
 * Same preconditions as `sendChangeReviewToConversation`: a missing credential or
 * a running conversation is reported, never silently dropped. `sideLabels` lets
 * the caller keep the wording localised without this module importing i18n.
 */
export async function sendInlineCommentsToConversation(
  comments: InlineCommentForReview[],
  sideLabels: { original: string; modified: string } = {
    original: 'original',
    modified: 'changed version',
  }
): Promise<void> {
  if (comments.length === 0) {
    throw new Error(ReviewErrorKey.NO_CHANGES_TO_REVIEW)
  }

  const settings = useSettingsStore.getState()
  if (
    settings.hasApiKeyLoaded &&
    !settings.hasApiKey &&
    !isCredentialPending(settings.providerType)
  ) {
    throw new Error(ReviewErrorKey.PLEASE_CONFIGURE_API_KEY)
  }

  const conversationStore = useConversationStore.getState()
  const { directoryHandle } = useAgentStore.getState()

  let targetConvId = conversationStore.activeConversationId
  if (!targetConvId) {
    const conv = conversationStore.createNew('Diff Comments Review')
    targetConvId = conv.id
    await conversationStore.setActive(targetConvId)
  }

  if (conversationStore.isConversationRunning(targetConvId)) {
    throw new Error(ReviewErrorKey.CONVERSATION_RUNNING)
  }

  const payload = comments
    .map((item) => {
      const sideLabel = item.side === 'modified' ? sideLabels.modified : sideLabels.original
      const lineLabel =
        item.startLine === item.endLine
          ? `L${item.startLine}`
          : `L${item.startLine}-L${item.endLine}`
      return `- ${item.path} [${sideLabel} ${lineLabel}] ${item.text}`
    })
    .join('\n')

  const userMessage = createUserMessage(
    `Please review the following inline comments I left on the diff:\n\n${payload}`
  )
  const currentConv = useConversationStore
    .getState()
    .conversations.find((c) => c.id === targetConvId)
  const currentMessages = currentConv ? [...currentConv.messages, userMessage] : [userMessage]
  conversationStore.updateMessages(targetConvId, currentMessages)

  await conversationStore.runAgent(
    targetConvId,
    settings.providerType,
    settings.modelName,
    settings.maxTokens,
    directoryHandle
  )
}
