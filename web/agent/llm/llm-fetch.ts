import { createExtensionFetch, getMCPNetworkBridge, type MCPNetworkBridge } from '@/mcp/extension-fetch'
import { getProviderConfig, getProvidersByCategory } from '@/agent/providers/types'
import { getGatewayBaseURL } from '@/agent/providers/gateway-base-url'

const RESPONSE_HEADERS_TIMEOUT_MS = 5 * 60 * 1000

/** Every gateway API call lives under `/v1/...` (auth, models, quotas). */
const GATEWAY_API_NAMESPACE = '/v1'

/**
 * Gateway (Nutstore AI) traffic must never transit the extension relay —
 * including the device-code login/authorization flow. Base URL comes from
 * the shared dependency-free helper; importing llm-gateway-provider here
 * would close the auth → llm-fetch → provider import cycle (issue #391).
 */
function isGatewayUrl(input: RequestInfo | URL): boolean {
  const raw = input instanceof Request ? input.url : String(input)
  try {
    return isWithinBase(new URL(raw), getGatewayBaseURL())
  } catch {
    return false
  }
}

export function createLlmFetch(
  directFetch: typeof fetch,
  getBridge: () => MCPNetworkBridge | undefined = getMCPNetworkBridge,
): typeof fetch {
  return (input, init) => {
    const bridge = getBridge()
    if (
      bridge?.ready &&
      bridge.mcpNetworkCapabilities?.version === 2 &&
      typeof bridge.mcpNetworkFetch === 'function' &&
      !isGatewayUrl(input)
    ) {
      // Select the transport once. Never retry a dispatched request through
      // the browser: the upstream may already have accepted a paid generation.
      return createExtensionFetch(RESPONSE_HEADERS_TIMEOUT_MS, () => bridge)(input, init)
    }
    if (isGatewayUrl(input)) return gatewayDirectFetch(directFetch)(input, init)
    return directFetch(input, init)
  }
}

/**
 * Direct-transport twin of `createExtensionFetch` for gateway traffic
 * (issue #394, finding 1): bounds the wait for response headers and never
 * follows redirects. The relay already refuses redirects (a 3xx would
 * escape the endpoint policy); following one here would replay the
 * request — including any Authorization header — to the redirect target.
 * `redirect: 'manual'` returns an `opaqueredirect` (status 0) response,
 * which gatewayFetch reports as a plain non-2xx HTTP error, matching how
 * the relay surfaces a refused redirect.
 */
function gatewayDirectFetch(directFetch: typeof fetch): typeof fetch {
  return (input, init) => {
    // Compose, never clobber: a caller's AbortSignal (from init, or carried
    // by a Request object when init is absent) must still cancel the request.
    const callerSignal =
      init?.signal ?? (input instanceof Request ? input.signal : undefined)
    const signal = AbortSignal.any([
      AbortSignal.timeout(RESPONSE_HEADERS_TIMEOUT_MS),
      ...(callerSignal ? [callerSignal] : []),
    ])
    return directFetch(input, { ...init, redirect: 'manual', signal })
  }
}

export const llmFetch = createLlmFetch((input, init) => globalThis.fetch(input, init))

const installedWrappers = new WeakSet<typeof fetch>()
const resolvedBaseUrls = new Set<string>()

function isWithinBase(url: URL, baseUrl: string): boolean {
  try {
    const base = new URL(baseUrl)
    // Trailing-dot FQDNs parse to a distinct origin (`https://host.`), which
    // would let a dotted gateway URL fall back to the relay (issue #393).
    // Strip exactly ONE trailing dot, and reject multi-dot hostnames outright
    // (malformed either side — otherwise `host..` could normalize onto a
    // dotted `host.` base).
    if (/\.\.$/.test(url.hostname) || /\.\.$/.test(base.hostname)) return false
    const sameHost =
      url.protocol === base.protocol &&
      url.port === base.port &&
      url.hostname.replace(/\.$/, '') === base.hostname.replace(/\.$/, '')
    const path = base.pathname.replace(/\/+$/, '')
    // A root-path base (origin only, empty normalized path) must not capture
    // every same-origin URL — only the gateway's API namespace counts as
    // gateway traffic, so other providers on the same origin keep the relay
    // (issue #394, finding 3).
    if (!path) {
      return sameHost && url.pathname.startsWith(GATEWAY_API_NAMESPACE)
    }
    return sameHost && (url.pathname === path || url.pathname.startsWith(`${path}/`))
  } catch {
    return false
  }
}

function isSdkGenerationRequest(input: RequestInfo | URL, init?: RequestInit): boolean {
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
  if (method.toUpperCase() !== 'POST') return false
  let url: URL
  try {
    url = new URL(input instanceof Request ? input.url : String(input))
  } catch {
    return false
  }
  // Only SDK generation endpoints need interception. Discovery and auxiliary
  // calls use llmFetch explicitly; website assets and tools keep normal fetch.
  if (!/\/(?:chat\/completions|responses|messages)$/.test(url.pathname) &&
      !/\/models\/[^/]+:(?:streamGenerateContent|generateContent)$/.test(url.pathname)) return false

  for (const base of resolvedBaseUrls) {
    if (isWithinBase(url, base)) return true
  }
  // Read the registry at dispatch time so asynchronously restored custom and
  // gateway providers work without reinstalling the wrapper.
  return Object.values(getProvidersByCategory()).flat().some(({ type }) => {
    if (type === 'codex-oauth') return false
    const base = getProviderConfig(type)?.baseURL
    return !!base && isWithinBase(url, base)
  })
}

/**
 * pi-ai's native SDK handlers have no injectable fetch option. Permanently
 * route their known generation endpoints, preserving concurrent requests and
 * the existing Codex OAuth wrapper in the captured fallback chain.
 */
export function installLlmBridgeFetch(baseUrl?: string): void {
  if (baseUrl) resolvedBaseUrls.add(baseUrl)
  if (installedWrappers.has(globalThis.fetch)) return
  const directFetch = globalThis.fetch.bind(globalThis)
  const sdkFetch = createLlmFetch(directFetch)
  const wrapped: typeof fetch = (input, init) => isSdkGenerationRequest(input, init)
    ? sdkFetch(input, init)
    : directFetch(input, init)
  installedWrappers.add(wrapped)
  globalThis.fetch = wrapped
}
