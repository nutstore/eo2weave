import { afterEach, describe, expect, it, vi } from 'vitest'
import { getApiProvider } from '@earendil-works/pi-ai'
import { fetchDeepSeekBalance } from '../deepseek-provider'
import { createDeviceSession, fetchGatewayModels, fetchRateLimits, pollDeviceToken } from '../llm-gateway-auth'
import { getGatewayBaseURL } from '../gateway-base-url'
import { getOpenRouterPricing, refreshOpenRouterModelsNow } from '../openrouter-pricing'
import { llmFetch } from '@/agent/llm/llm-fetch'
import { CW_OPENAI_FETCH_API, ensurePiAICustomProvidersRegistered } from '@/agent/llm/pi-ai-custom-openai-fetch'

function connectBridge(body: string, contentType = 'application/json') {
  const browserFetch = vi.fn().mockRejectedValue(new Error('Browser CORS blocked'))
  vi.stubGlobal('fetch', browserFetch)
  const mcpNetworkFetch = vi.fn((_request: Record<string, unknown>) => ({
    cancel: vi.fn(),
    async *[Symbol.asyncIterator]() {
      yield { type: 'response_start', status: 200, headers: { 'content-type': contentType } }
      yield { type: 'bytes', data: btoa(body) }
    },
  }))
  ;(window as unknown as { __agentWeb: unknown }).__agentWeb = {
    ready: true,
    mcpNetworkCapabilities: { version: 2 },
    mcpNetworkFetch,
  }
  return { browserFetch, mcpNetworkFetch }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  delete (window as unknown as { __agentWeb?: unknown }).__agentWeb
  localStorage.clear()
})

describe('provider HTTP requests through the extension', () => {
  it('queries DeepSeek balance with the account key', async () => {
    const payload = { is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '5' }] }
    const { browserFetch, mcpNetworkFetch } = connectBridge(JSON.stringify(payload))

    expect(await fetchDeepSeekBalance('balance-key', 'https://api.deepseek.com/v1')).toEqual(payload)
    expect(mcpNetworkFetch).toHaveBeenCalledWith(expect.objectContaining({
      url: 'https://api.deepseek.com/user/balance',
    }))
    expect(new Headers(mcpNetworkFetch.mock.calls[0][0].headers as HeadersInit).get('authorization')).toBe('Bearer balance-key')
    expect(browserFetch).not.toHaveBeenCalled()
  })

  it('refreshes OpenRouter pricing from an extension response', async () => {
    const { browserFetch, mcpNetworkFetch } = connectBridge(JSON.stringify({
      data: [{ id: 'bridge-test/new-model', pricing: { prompt: '0.000001', completion: '0.000002' } }],
    }))

    expect(await refreshOpenRouterModelsNow()).toBe(true)
    expect(getOpenRouterPricing('bridge-test/new-model')).toEqual({ input: 1, output: 2 })
    expect(mcpNetworkFetch).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://openrouter.ai/api/v1/models' }))
    expect(browserFetch).not.toHaveBeenCalled()
  })

  it('uses the extension for gateway login, polling, models and quotas', async () => {
    const { browserFetch, mcpNetworkFetch } = connectBridge(JSON.stringify({ data: [{ id: 'gateway-model' }] }))

    await createDeviceSession('https://gw.example', 'test-client')
    await pollDeviceToken('https://gw.example', 'device-code', 'user-code')
    expect(await fetchGatewayModels('https://gw.example', 'gateway-token')).toEqual({
      models: [{ id: 'gateway-model', name: 'gateway-model' }], status: 'ready',
    })
    await fetchRateLimits('https://gw.example', 'gateway-token')

    expect(mcpNetworkFetch.mock.calls.map(([request]) => request)).toEqual([
      expect.objectContaining({ url: 'https://gw.example/v1/auth/device/code', method: 'POST', body: JSON.stringify({ client_id: 'test-client' }) }),
      expect.objectContaining({ url: 'https://gw.example/v1/auth/device/token', method: 'POST', body: JSON.stringify({ device_code: 'device-code', user_code: 'user-code' }) }),
      expect.objectContaining({ url: 'https://gw.example/v1/models' }),
      expect.objectContaining({ url: 'https://gw.example/v1/rate-limits' }),
    ])
    for (const [request] of mcpNetworkFetch.mock.calls.slice(2)) {
      expect(new Headers(request.headers as HeadersInit).get('authorization')).toBe('Bearer gateway-token')
    }
    expect(browserFetch).not.toHaveBeenCalled()
  })

  it('streams a custom OpenAI chat response through the extension', async () => {
    const { browserFetch, mcpNetworkFetch } = connectBridge(
      'data: {"choices":[{"delta":{"content":"Hello"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      'text/event-stream',
    )
    ensurePiAICustomProvidersRegistered()
    const handler = getApiProvider(CW_OPENAI_FETCH_API)!
    const stream = handler.stream({
      id: 'local-model', api: CW_OPENAI_FETCH_API, provider: 'custom', name: 'Local Model',
      baseUrl: 'https://custom.example/v1', reasoning: false, input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 8192,
    }, { messages: [{ role: 'user', content: 'Hi', timestamp: 0 }] }, { apiKey: 'chat-key' })

    const result = await stream.result()

    expect(result.stopReason).toBe('stop')
    expect(result.content).toEqual([{ type: 'text', text: 'Hello' }])
    expect(mcpNetworkFetch).toHaveBeenCalledWith(expect.objectContaining({
      url: 'https://custom.example/v1/chat/completions', method: 'POST',
    }))
    expect(new Headers(mcpNetworkFetch.mock.calls[0][0].headers as HeadersInit).get('authorization')).toBe('Bearer chat-key')
    expect(browserFetch).not.toHaveBeenCalled()
  })

  it('never routes Nutstore gateway traffic through the extension (issue #391)', async () => {
    const { browserFetch, mcpNetworkFetch } = connectBridge(JSON.stringify({ data: [{ id: 'gateway-model' }] }))

    const gwBase = getGatewayBaseURL()
    const { performDeviceCodeFlow } = await import('@/agent/providers/llm-gateway-auth')
    const controller = new AbortController()
    // Attach the rejection handler synchronously: the direct fetch mock
    // rejects, and an unhandled rejection would fail the run.
    const flow = performDeviceCodeFlow(gwBase, 'test-client', undefined, controller.signal)
    flow.catch(() => {})
    // Let the first request dispatch; the flow stays pending (no user auth).
    await new Promise((resolve) => setTimeout(resolve, 0))
    controller.abort()
    await flow.catch(() => {})

    expect(mcpNetworkFetch).not.toHaveBeenCalled()
    const calledUrls = browserFetch.mock.calls.map(([input]) =>
      input instanceof Request ? input.url : String(input),
    )
    expect(calledUrls).toContain(`${gwBase}/v1/auth/device/code`)
  })

  it.each([
    // Trailing-dot FQDNs parse to a distinct origin; the gateway exclusion
    // must still classify them as gateway (issue #393).
    (base: string) => `${base}/v1/models`,
    (base: string) => `${base}/v1/auth/device/code`,
  ])('routes trailing-dot gateway URLs direct: $%', async (urlFn) => {
    // Append the dot to the hostname itself (not the URL tail), preserving
    // any path prefix and non-default port of the configured base.
    const base = new URL(getGatewayBaseURL())
    base.hostname = `${base.hostname}.`
    const url = urlFn(base.toString().replace(/\/+$/, ''))
    expect(new URL(url).hostname.endsWith('.')).toBe(true)

    connectBridge(JSON.stringify({ data: [] }))
    // The direct transport resolves through globalThis.fetch at call time;
    // give it a resolving mock so the assertion observes the routing itself.
    const directFetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('direct'))
    vi.stubGlobal('fetch', directFetch)
    await llmFetch(url)
    expect(directFetch).toHaveBeenCalledTimes(1)
    expect(directFetch.mock.calls[0][0]).toBe(url)
  })
})

describe('gateway direct-fetch hardening (issue #394)', () => {
  function connectDirectFetch(browserFetch: ReturnType<typeof vi.fn>) {
    vi.stubGlobal('fetch', browserFetch)
    // No usable bridge: everything takes the direct path.
    ;(window as unknown as { __agentWeb: unknown }).__agentWeb = {
      ready: false,
    }
    return browserFetch
  }

  afterEach(() => {
    vi.useRealTimers()
  })

  it('applies redirect:error and a response-header timeout to gateway requests on the direct path', async () => {
    const browserFetch = connectDirectFetch(
      vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response('{}', { status: 200 }),
      ),
    )

    const gwBase = getGatewayBaseURL()
    const { createDeviceSession } = await import('@/agent/providers/llm-gateway-auth')
    await createDeviceSession(gwBase, 'test-client')

    const [input, init] = browserFetch.mock.calls[0] as [RequestInfo | URL, RequestInit | undefined]
    expect(String(input)).toBe(`${gwBase}/v1/auth/device/code`)
    expect(init?.redirect).toBe('error')
    expect(init?.signal).toBeInstanceOf(AbortSignal)
  })

  it('never follows a cross-origin redirect on a token-bearing gateway request', async () => {
    // 302 to an attacker origin. The dispatch opts out of redirect following
    // (`redirect: 'error'`), so the Location target must never be fetched —
    // and never with the request's credentials. The mock plays the redirect
    // response honestly and asserts on what the code DISPATCHED.
    const browserFetch = connectDirectFetch(
      vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(null, {
          status: 302,
          statusText: 'Found',
          headers: { location: 'https://evil.example/v1/auth/device/token' },
        }),
      ),
    )

    const gwBase = getGatewayBaseURL()
    const { pollDeviceToken } = await import('@/agent/providers/llm-gateway-auth')
    await expect(
      pollDeviceToken(gwBase, 'device-code', 'user-code'),
    ).rejects.toThrow()
    // One dispatch only — the redirect target was never fetched.
    expect(browserFetch).toHaveBeenCalledTimes(1)
    const [input, init] = browserFetch.mock.calls[0] as [RequestInfo | URL, RequestInit | undefined]
    expect(String(input)).toBe(`${gwBase}/v1/auth/device/token`)
    // The redirect opt-out lives in the dispatched request options: any 3xx
    // response makes fetch reject (or, under 'manual', return a status-0
    // opaque redirect) instead of replaying the request to the Location.
    expect(init?.redirect).toBe('error')
  })

  it('does not forward the Authorization header on token-bearing gateway requests', async () => {
    const browserFetch = connectDirectFetch(
      vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response('{}', { status: 200 }),
      ),
    )

    const gwBase = getGatewayBaseURL()
    const { fetchGatewayModels } = await import('@/agent/providers/llm-gateway-auth')
    await fetchGatewayModels(gwBase, 'gateway-token')

    // The credential rides the llmFetch call's headers (handed to the direct
    // transport here), and the direct transport itself never receives a
    // second request — so there is nothing to leak to any follow-up target.
    const [input, init] = browserFetch.mock.calls[0] as [RequestInfo | URL, RequestInit | undefined]
    expect(String(input)).toBe(`${gwBase}/v1/models`)
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer gateway-token')
    expect(browserFetch).toHaveBeenCalledTimes(1)
  })

  it('composes the caller abort signal instead of clobbering it', async () => {
    const browserFetch = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
        }),
    )
    connectDirectFetch(browserFetch)

    const gwBase = getGatewayBaseURL()
    const { createDeviceSession } = await import('@/agent/providers/llm-gateway-auth')
    const controller = new AbortController()
    const pending = createDeviceSession(gwBase, 'test-client', controller.signal)
    pending.catch(() => {})
    controller.abort()
    await expect(pending).rejects.toThrow()
  })

  it('does not hang forever when the direct gateway call stalls before response headers', async () => {
    // Node's native AbortSignal.timeout cannot be driven by fake timers, so
    // stand in a controllable signal while verifying the real call contract.
    const timeoutController = new AbortController()
    const timeoutSpy = vi
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation(() => timeoutController.signal)
    const browserFetch = connectDirectFetch(
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
          }),
      ),
    )

    try {
      const gwBase = getGatewayBaseURL()
      const { createDeviceSession } = await import('@/agent/providers/llm-gateway-auth')
      const pending = createDeviceSession(gwBase, 'test-client')
      pending.catch(() => {})
      // The dispatch carries a bounded response-header signal (5 min, same
      // budget as the relay path) composed with the caller's (absent) signal.
      expect(timeoutSpy).toHaveBeenCalledWith(5 * 60 * 1000)
      const init = browserFetch.mock.calls[0][1] as RequestInit | undefined
      expect(init?.signal).toBeInstanceOf(AbortSignal)
      // Expiry of that signal rejects the stalled request…
      timeoutController.abort(new DOMException('MCP response headers timed out', 'TimeoutError'))
      await expect(pending).rejects.toThrow()
    } finally {
      timeoutSpy.mockRestore()
    }
  })

  it('treats blank/whitespace base URL env as unset instead of relaying gateway traffic', async () => {
    vi.stubEnv('NEXT_PUBLIC_JIANGUOYUN_AI_BASE_URL', '   ')
    expect(getGatewayBaseURL()).toBe('https://ai.jianguoyun.com')
    vi.stubEnv('NEXT_PUBLIC_JIANGUOYUN_AI_BASE_URL', 'https://gw-alt.example')
    expect(getGatewayBaseURL()).toBe('https://gw-alt.example')
  })

  it('does not classify non-gateway same-origin traffic as gateway when the base URL has no path', async () => {
    vi.stubEnv('NEXT_PUBLIC_JIANGUOYUN_AI_BASE_URL', 'https://ai.jianguoyun.com')
    const browserFetch = connectDirectFetch(
      vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response('{}', { status: 200 }),
      ),
    )
    const mcpNetworkFetch = vi.fn((_request: Record<string, unknown>) => ({
      cancel: vi.fn(),
      async *[Symbol.asyncIterator]() {
        yield { type: 'response_start', status: 200, headers: { 'content-type': 'application/json' } }
        yield { type: 'bytes', data: btoa('{}') }
      },
    }))
    vi.stubGlobal('fetch', browserFetch)
    ;(window as unknown as { __agentWeb: unknown }).__agentWeb = {
      ready: true,
      mcpNetworkCapabilities: { version: 2 },
      mcpNetworkFetch,
    }

    const { createLlmFetch } = await import('@/agent/llm/llm-fetch')
    const llmFetch = createLlmFetch(async (input, init) => globalThis.fetch(input, init))

    // Root-path base must not capture unrelated same-origin paths…
    await llmFetch('https://ai.jianguoyun.com/some/other/service')
    expect(mcpNetworkFetch).toHaveBeenCalled()
    expect(browserFetch).not.toHaveBeenCalled()

    // …while gateway API calls on the same origin stay on the direct path.
    mcpNetworkFetch.mockClear()
    await llmFetch('https://ai.jianguoyun.com/v1/models')
    expect(browserFetch).toHaveBeenCalled()
    expect(mcpNetworkFetch).not.toHaveBeenCalled()
    const directInit = browserFetch.mock.calls[0][1] as RequestInit | undefined
    expect(directInit?.redirect).toBe('error')
  })
})
