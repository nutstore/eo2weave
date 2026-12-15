/**
 * Map an internal provider id onto the tracking plan's `connection_name`.
 *
 * Lives here rather than inside `store/settings.store.ts` for two reasons: it
 * is analytics vocabulary, not store behaviour, and keeping it pure means it
 * can be tested without standing up the whole settings store.
 *
 * The plan's vocabulary is coarser than our provider taxonomy, and three ids
 * would be wrong or indistinguishable if reported raw:
 *
 *   - `llm-gateway`  → `nutstore`  the built-in Nutstore AI gateway
 *   - `codex-oauth`  → `chatgpt`   ChatGPT account authorization
 *   - `custom-*`     → `custom`    user-supplied base URL + key
 *
 * ORDER MATTERS. `codex-oauth` is registered through the same dynamic registry
 * as `custom-*` providers (see `store/extension.store.ts`), so
 * `isCustomProviderType()` is TRUE for it. Checking the custom branch first
 * would collapse ChatGPT authorization into `custom` — making it
 * indistinguishable from a hand-configured provider in every dashboard, and
 * ChatGPT authorization is precisely the connection the extension exists to
 * drive. The explicit comparison must therefore come first.
 *
 * Everything else is a catalogue provider and reports its own id.
 */

import { CODEX_OAUTH_PROVIDER_ID, isCustomProviderType } from '@/agent/providers/types'

/** The gateway provider id. Kept local: settings.store owns the constant. */
const LLM_GATEWAY_ID = 'llm-gateway'

export function analyticsConnectionName(providerType: string): string {
  if (providerType === LLM_GATEWAY_ID) return 'nutstore'
  if (providerType === CODEX_OAUTH_PROVIDER_ID) return 'chatgpt'
  if (isCustomProviderType(providerType)) return 'custom'
  return providerType
}
