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
 * must FAIL CLOSED: llm-fetch classifies requests by URL match, so an
 * unparseable base would send gateway auth + API traffic through the
 * extension relay (issue #394, finding 2). Returning the default origin
 * keeps those requests on the direct path.
 */
export function getGatewayBaseURL(): string {
  const configured = process.env.NEXT_PUBLIC_JIANGUOYUN_AI_BASE_URL?.trim()
  return configured || 'https://ai.jianguoyun.com'
}
