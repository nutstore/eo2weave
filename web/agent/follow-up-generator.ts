/**
 * Follow-up Suggestion Generator
 *
 * Generates follow-up suggestion chips after a successful agent turn, using
 * the SAME model/provider the conversation just ran on (mirrors
 * title-generator; there is deliberately no per-provider flash table — see
 * docs on the removed FLASH_MODEL_CONFIGS: it silently disabled suggestions
 * for any provider missing an entry, and its model names kept rotting).
 *
 * One LLM call asks for 3 candidate suggestions (one per line); failures are
 * swallowed and yield an empty result — suggestions are decorative, never
 * load-bearing.
 */

import { createLLMProvider } from './llm/provider-factory'
import type { Message } from './message-types'
import { isHumanUserMessage } from '@/agent/message-types'
import { selectConversationTranscript } from '@/agent/message-projections'
import type { LLMProviderType } from '@/agent/providers/types'

/** Model + endpoint + API mode the conversation just used. */
export interface FollowUpModelConfig {
  apiKey: string
  providerType: LLMProviderType
  baseUrl: string
  model: string
  /** Required for custom providers ('chat-completions' | 'responses'). */
  apiMode?: 'chat-completions' | 'responses'
}

/** How many chips to render. One call generates all of them. */
export const FOLLOW_UP_SUGGESTION_COUNT = 3

const MAX_SUGGESTION_CHARS = 30

/**
 * Build messages for follow-up generation.
 * Uses only the last turn (last real user message + the assistant response
 * after it) — the same transcript rules as before the chips redesign.
 */
function buildFollowUpMessages(messages: Message[]): Array<{
  role: 'user' | 'assistant'
  content: string
}> {
  const chatMessages: Array<{ role: 'user' | 'assistant'; content: string }> = []

  // Find last user message
  let lastUserIndex = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (isHumanUserMessage(messages[i])) {
      lastUserIndex = i
      break
    }
  }
  const lastUserMessage = messages[lastUserIndex]

  // Find last assistant message (after the last user message) with actual content
  let lastAssistantMessage: Message | null = null
  if (lastUserMessage) {
    for (let i = messages.length - 1; i > lastUserIndex; i--) {
      const msg = messages[i]
      if (
        msg.role === 'assistant' &&
        msg.content &&
        msg.content.trim().length > 0
      ) {
        lastAssistantMessage = msg
        break
      }
    }
  }

  if (lastUserMessage) {
    chatMessages.push({
      role: 'user',
      content: lastUserMessage.content || '...',
    })
  }

  if (lastAssistantMessage) {
    chatMessages.push({
      role: 'assistant',
      content: lastAssistantMessage.content!,
    })
  }

  // Bilingual prompt (same pattern as title-generator): the model infers the
  // conversation language from the transcript and answers in that language.
  chatMessages.push({
    role: 'user',
    content:
      '根据以上对话，站在用户视角写出 3 个用户最可能接着说的话（追问、补充要求或指示）。' +
      `每行一条、共 ${FOLLOW_UP_SUGGESTION_COUNT} 条，每条不超过 15 个字，不要编号、不要前缀、不要解释。\n` +
      `Based on the conversation above, write ${FOLLOW_UP_SUGGESTION_COUNT} short follow-up messages the user would most likely send next ` +
      `(a question, a request, or an instruction). One per line, no numbering, no prefix, no explanation. ` +
      'Each line stays under 15 words. Match the language of the conversation.',
  })

  return chatMessages
}

/**
 * Normalize one suggestion line: strip reasoning blocks, list numbering,
 * common prefixes and trailing punctuation, then cap the length.
 * Returns an empty string when nothing usable remains.
 */
function cleanSuggestionLine(raw: string): string {
  let cleaned = raw.trim()
  // Some models (minimax/qwen family) emit <think>/<thinking> blocks before
  // the answer; a stray unclosed tag means everything after it is reasoning
  // too. Both spellings parseThinkTags recognizes must be stripped here.
  cleaned = cleaned.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '').trim()
  cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  cleaned = cleaned.replace(/<think(?:ing)?>[\s\S]*$/gi, '').trim()
  if (!cleaned) return ''

  // Strip list numbering the model may add despite the instruction
  cleaned = cleaned.replace(/^(?:\d+[.、)）]|[-*•])\s*/, '')

  // Remove common prefixes if the AI added them
  const prefixes = ['follow-up:', 'question:', 'suggestion:', 'Q:', 'Q.', 'Q：']
  for (const prefix of prefixes) {
    if (cleaned.toLowerCase().startsWith(prefix.toLowerCase())) {
      cleaned = cleaned.slice(prefix.length).trim()
    }
  }

  // Remove trailing punctuation that's not part of the question
  cleaned = cleaned.replace(/[。，,；;!?！？.]+$/, '')

  if (cleaned.length > MAX_SUGGESTION_CHARS) {
    cleaned = cleaned.slice(0, MAX_SUGGESTION_CHARS)
  }
  return cleaned
}

/**
 * Generate follow-up suggestions for the finished turn.
 *
 * @returns Up to 3 cleaned suggestions (may be fewer or empty on any failure)
 */
export async function generateFollowUp(
  messages: Message[],
  config: FollowUpModelConfig
): Promise<string[]> {
  try {
    const transcript = selectConversationTranscript(messages)
    // Skip if no messages or last message is from user
    if (transcript.length === 0) return []
    if (!transcript.some(isHumanUserMessage)) return []
    const lastMessage = transcript[transcript.length - 1]
    if (lastMessage.role === 'user') return []

    const provider = createLLMProvider({
      apiKey: config.apiKey,
      providerType: config.providerType,
      baseUrl: config.baseUrl,
      model: config.model,
      apiMode: config.apiMode,
      // No maxTokens: reasoning models (minimax/qwen) burn 50-100 tokens on a
      // <think> block first — a tight cap would truncate it and return nothing
      // (same lesson title-generator learned; see its chat() call).
    })

    const chatMessages = buildFollowUpMessages(transcript)

    const response = await provider.chat({
      messages: chatMessages,
    })

    const content = response.choices[0]?.message?.content
    if (!content) return []

    // Reasoning models can return a whole <think>/<thinking> block before the
    // suggestions. Cleaning per LINE cannot remove a multiline block (each
    // lone line survives the unclosed-tail strip), so drop the block from the
    // full response BEFORE splitting into suggestion lines.
    const withoutReasoning = content
      .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/<think(?:ing)?>[\s\S]*$/gi, '')

    const seen = new Set<string>()
    const suggestions: string[] = []
    for (const line of withoutReasoning.split('\n')) {
      const cleaned = cleanSuggestionLine(line)
      if (!cleaned || seen.has(cleaned)) continue
      seen.add(cleaned)
      suggestions.push(cleaned)
      if (suggestions.length >= FOLLOW_UP_SUGGESTION_COUNT) break
    }
    return suggestions
  } catch (error) {
    console.warn('[follow-up-generator] Failed to generate follow-up:', error)
    return []
  }
}

// Exported for testing
export { buildFollowUpMessages, cleanSuggestionLine }
