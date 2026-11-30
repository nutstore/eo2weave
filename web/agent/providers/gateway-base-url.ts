/**
 * Nutstore AI gateway base URL — single source of truth.
 *
 * Read by both `llm-gateway-provider.ts` (all gateway calls) and
 * `llm-fetch.ts` (the direct-transport exclusion, issue #391). Kept
 * dependency-free so llm-fetch can import it without closing the
 * auth → llm-fetch → provider import cycle.
 */
export function getGatewayBaseURL(): string {
  return process.env.NEXT_PUBLIC_JIANGUOYUN_AI_BASE_URL || 'https://ai.jianguoyun.com'
}
