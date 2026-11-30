/**
 * Nutstore AI gateway base URL — single source of truth.
 *
 * Read by both `llm-gateway-provider.ts` (all gateway calls) and
 * `llm-fetch.ts` (the direct-transport exclusion, issue #391). Kept
 * dependency-free so llm-fetch can import it without closing the
 * auth → llm-fetch → provider import cycle.
 *
 * A whitespace value counts as unset (the env var is often injected via
 * shell/build pipelines that leave trailing blanks). A misconfigured value
 * must FAIL CLOSED: llm-fetch classifies requests by URL match, so a
 * relative or otherwise unparseable base (e.g. `/api`) would make
 * isGatewayUrl unable to classify gateway requests and route token-bearing
 * gateway traffic through the extension relay to an app-relative URL
 * (issue #394, findings 2 + 7). Only an absolute http(s) URL is accepted;
 * anything else falls back to the default origin, which keeps gateway
 * requests on the direct path.
 */
const DEFAULT_GATEWAY_BASE_URL = 'https://ai.jianguoyun.com'

export function getGatewayBaseURL(): string {
  const configured = process.env.NEXT_PUBLIC_JIANGUOYUN_AI_BASE_URL?.trim()
  if (configured) {
    try {
      const parsed = new URL(configured)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        // Callers append paths directly (`baseURL + '/v1/...'`), so a
        // trailing slash would build '//v1/...' URLs (root base) or
        // 'base//v1/...' (path base) and knock gateway calls out of the
        // base match — routing them through the relay (Sourcery HIGH:
        // "Trailing-slash bases relay gateway calls"). Normalize them away.
        return parsed.origin + parsed.pathname.replace(/\/+$/, '')
      }
    } catch {
      // Relative or malformed values fail closed to the default below.
    }
  }
  return DEFAULT_GATEWAY_BASE_URL
}
