/**
 * Tests for the LLM Gateway (Nutstore AI) card's credential states.
 *
 * Regression: the card derived its "Logged in" badge from the mere presence
 * of the api-key row, so an expired session still showed "Logged in" with a
 * "Refresh" + "Log out" pair — the only available action was logging out
 * even though the user simply needed to log in again.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

type CredentialStatus = 'unknown' | 'valid' | 'expired' | 'missing'

const settingsState = vi.hoisted(() => ({
  triggerProviderRefresh: vi.fn(),
  pinModel: vi.fn(),
  unpinModel: vi.fn(),
  removePinnedModels: vi.fn(() => 0),
  markPinnedModelsSeen: vi.fn(),
  getStalePinnedModels: vi.fn(() => []),
  pinnedModelsByProvider: {} as Record<string, string[]>,
  modelCredentialStatus: 'unknown' as CredentialStatus,
  setHasApiKey: vi.fn(),
  setGatewayCredentialStatus: vi.fn(),
  providerType: 'llm-gateway',
}))

vi.mock('@/store/settings.store', () => ({
  useSettingsStore: Object.assign(
    (selector?: (state: typeof settingsState) => unknown) =>
      selector ? selector(settingsState) : settingsState,
    { getState: () => settingsState }
  ),
}))

const apiKeyState = vi.hoisted(() => ({ key: 'stale-access-token' as string | null }))

const loadApiKeyMock = vi.hoisted(() => vi.fn(async () => apiKeyState.key))

vi.mock('@/security/api-key-store', () => ({
  saveApiKey: vi.fn(async () => {}),
  loadApiKey: loadApiKeyMock,
  deleteApiKey: vi.fn(async () => {}),
}))

const gatewayMock = vi.hoisted(() => ({
  performDeviceCodeFlow: vi.fn(
    async (
      _baseURL: string,
      _clientId: string,
      _onState?: (state: { status: string; userCode?: string }) => void
    ) => ({
      access_token: 'new-access-token',
      token_type: 'Bearer' as const,
      expires_in: 3600,
      refresh_token: 'new-refresh-token',
      refresh_expires_in: 3600,
    })
  ),
  logoutGateway: vi.fn(),
  getValidAccessToken: vi.fn<() => Promise<string | null>>(async () => 'stale-access-token'),
  fetchGatewayModels: vi.fn(async () => ({
    models: [] as Array<{ id: string; name: string }>,
    status: 'failed' as 'ready' | 'empty' | 'failed',
  })),
  prepareGatewayModels: vi.fn(),
  getGatewayCredentialStatus: vi.fn(() => 'unknown'),
  hasStoredTokens: vi.fn(() => true),
  hasStoredSession: vi.fn(async () => true),
  registerGatewayModels: vi.fn(),
  catalogVersion: 0,
  authGeneration: 0,
  updateGatewayModels: vi.fn(async () => []),
  getProviderCatalogStatus: vi.fn(() => 'ready' as 'ready' | 'empty' | 'failed' | undefined),
  persistDeviceLoginTokens: vi.fn(),
  fetchGatewayRateLimits: vi.fn(async () => {
    throw new Error('Nutstore AI login has expired. Please log in again.')
  }),
  submitMonthlyClaim: vi.fn(async () => {
    throw new Error('unexpected claim in test')
  }),
}))

const realGatewayRegistration = vi.hoisted(() => ({
  register: null as
    | null
    | typeof import('@/agent/providers/llm-gateway-provider').registerGatewayModels,
}))

vi.mock('@/agent/providers/llm-gateway-auth', () => ({
  performDeviceCodeFlow: gatewayMock.performDeviceCodeFlow,
  persistDeviceLoginTokens: gatewayMock.persistDeviceLoginTokens,
  logoutGateway: gatewayMock.logoutGateway,
  getValidAccessToken: gatewayMock.getValidAccessToken,
  getGatewayAuthSessionGeneration: () => gatewayMock.authGeneration,
  onGatewayTokensPurged: vi.fn(() => () => {}),
  fetchGatewayModels: gatewayMock.fetchGatewayModels,
  getGatewayCredentialStatus: gatewayMock.getGatewayCredentialStatus,
  hasStoredTokens: gatewayMock.hasStoredTokens,
  hasStoredSession: gatewayMock.hasStoredSession,
  // ProviderManager imports this for the re-open authorization link (#520081);
  // missing here, any future test rendering the device-flow UI would hit the
  // "No export is defined on the mock" proxy error.
  buildAuthorizationUrl: (uri: string, userCode?: string) =>
    userCode && !uri.includes('user_code=')
      ? `${uri}${uri.includes('?') ? '&' : '?'}user_code=${encodeURIComponent(userCode)}&utm_source=weave.eo2suite.cn`
      : uri.includes('utm_source=')
        ? uri
        : `${uri}${uri.includes('?') ? '&' : '?'}utm_source=weave.eo2suite.cn`,
  // Consumed by handleLogout's purge-failure badge re-derivation (which key
  // to check for a surviving refresh-token backup). Missing here, the
  // binding access throws inside that catch and silently keeps the card
  // logged out — exactly the bug the purge-failure test guards against.
  LLM_GATEWAY_REFRESH_TOKEN_KEY_ID: '__llm_gateway_refresh_token__',
}))

const applyGatewayLoginTokensMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/gateway-login', () => ({
  applyGatewayLoginTokens: applyGatewayLoginTokensMock,
  MODEL_DISCOVERY_TIMEOUT_MS: 15_000,
}))

vi.mock('@/agent/providers/llm-gateway-provider', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/agent/providers/llm-gateway-provider')>()
  realGatewayRegistration.register = actual.registerGatewayModels
  return {
    LLM_GATEWAY_PROVIDER_TYPE: 'llm-gateway',
    getLLMGatewayApiKeyProviderKey: () => '__llm_gateway_token__',
    getLLMGatewayBaseURL: () => 'https://ai.jianguoyun.com',
    getLLMGatewayClientId: () => 'test-client-id',
    updateGatewayModels: gatewayMock.updateGatewayModels,
    isLLMGatewayConfigured: () => true,
    fetchGatewayRateLimits: gatewayMock.fetchGatewayRateLimits,
    submitMonthlyClaim: gatewayMock.submitMonthlyClaim,
    // The card re-registers a fetched catalog with the gateway provider via a
    // DYNAMIC import of this module (finding: "unusable model catalog").
    registerGatewayModels: gatewayMock.registerGatewayModels,
    prepareGatewayModels: gatewayMock.prepareGatewayModels,
    retainSupersededGatewayModels: actual.retainSupersededGatewayModels,
    beginGatewayCatalogRefresh: () => ++gatewayMock.catalogVersion,
    isGatewayCatalogRefreshCurrent: (version: number) => version === gatewayMock.catalogVersion,
    clearGatewayCatalogForReauth: vi.fn(),
  }
})

/**
 * The claim flows must drop the SHARED composer reading after a successful
 * claim (separate spy — if this mock forwarded to the provider spy the two
 * paths would be indistinguishable, the same trap the banner tests hit).
 *
 * `getGatewayRateLimits` is the READ path: the card now goes through the shared
 * cache instead of the provider, so it forwards to the provider spy. That is
 * deliberate here — these tests are about what the CARD renders given a
 * response, not about cache behaviour (covered by
 * gateway-rate-limits-cache.test.ts).
 */
const cacheMock = vi.hoisted(() => ({
  invalidateGatewayRateLimits: vi.fn(),
}))

/**
 * Every `getGatewayRateLimits` call's options, in order. Hoisted because
 * `vi.mock` factories run before module-level `const` declarations.
 */
const cacheReads = vi.hoisted(() => [] as (undefined | { refresh?: boolean })[])

vi.mock('@/agent/providers/gateway-rate-limits-cache', () => ({
  ...cacheMock,
  // Forward reads to the provider spy so the existing response fixtures keep
  // driving the card. The cache's own semantics are tested separately.
  //
  // `fetchGatewayRateLimits` takes no arguments, so the cache option cannot be
  // forwarded through it. Instead this mock records the option on the shared
  // `cacheReads` array, which is where the "did this read ask for fresh data"
  // assertion looks. The provider spy stays a faithful zero-arg call.
  getGatewayRateLimits: (options?: { refresh?: boolean }) => {
    cacheReads.push(options)
    return gatewayMock.fetchGatewayRateLimits()
  },
}))

/**
 * `'submit-then-invalidate'` when the claim settled before the cache was
 * dropped, `'invalidate-then-submit'` when it was dropped too early, and
 * `'incomplete'` if one of the two never ran.
 *
 * Uses vitest's own `invocationCallOrder`, a global monotonic counter across
 * all mocks — no hand-maintained bookkeeping to get out of sync.
 */
function invalidationOrder(): string {
  const submit = gatewayMock.submitMonthlyClaim.mock.invocationCallOrder
  const invalidate = cacheMock.invalidateGatewayRateLimits.mock.invocationCallOrder
  if (submit.length === 0 || invalidate.length === 0) return 'incomplete'
  // Compare the LAST submit against the FIRST invalidate: a retry path submits
  // twice, and the invalidation must follow the successful one.
  return submit[submit.length - 1] < invalidate[0]
    ? 'submit-then-invalidate'
    : 'invalidate-then-submit'
}

vi.mock('@/agent/providers/types', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/agent/providers/types')>()
  return {
    ...actual,
    getProviderCatalogStatus: gatewayMock.getProviderCatalogStatus,
  }
})

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))

vi.mock('@creatorweave/ui', () => ({
  BrandInput: (props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
  BrandButton: (props: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{props.children}</button>
  ),
  BrandDialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div>{children}</div> : null,
  BrandDialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  BrandDialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  BrandDialogBody: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  BrandDialogFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  BrandDialogTitle: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  BrandDialogClose: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))

import { LLMGatewayCard } from '../ProviderManager'
import { useI18nStore } from '@/i18n/store'
import {
  getModelsForProvider,
  registerDynamicProvider,
  unregisterDynamicProvider,
} from '@/agent/providers/types'

/**
 * Wait for the logged-in panel — it owns the pinned-models section, which the
 * logged-out panel never renders.
 */
async function waitForLoggedInPanel() {
  await screen.findByText('My Models')
}

describe('LLMGatewayCard credential state', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    gatewayMock.catalogVersion = 0
    gatewayMock.authGeneration = 0
    unregisterDynamicProvider('llm-gateway')
    registerDynamicProvider(
      'llm-gateway',
      { baseURL: 'https://ai.jianguoyun.com/v1', modelName: 'glm-5.2', headers: {} },
      {
        category: 'chinese',
        displayName: 'Nutstore AI',
        models: [{ id: 'glm-5.2', name: 'GLM', capabilities: ['code'], contextWindow: 200_000 }],
        catalogStatus: 'ready',
      }
    )
    gatewayMock.registerGatewayModels.mockImplementation(
      (
        ...args: Parameters<
          typeof import('@/agent/providers/llm-gateway-provider').registerGatewayModels
        >
      ) => realGatewayRegistration.register!(...args)
    )
    gatewayMock.prepareGatewayModels.mockReset()
    gatewayMock.prepareGatewayModels.mockImplementation(async () => {
      const { models, status } = await gatewayMock.fetchGatewayModels()
      return {
        models: models.map((m) => ({ ...m, capabilities: ['code'] as const })),
        status,
        authGeneration: 0,
      }
    })
    // Logout's session-freshness guard: default to "no newer login" so the
    // logged-out UI path runs; individual tests override when needed.
    gatewayMock.getGatewayCredentialStatus.mockReturnValue('unknown')
    // Shared credential state: default to live tokens so the login/logout
    // freshness guards pass; tests override to simulate another tab's purge.
    gatewayMock.hasStoredTokens.mockReturnValue(true)
    // The card asks the session-aware check (#277); mirror the pair state so
    // per-test hasStoredTokens overrides keep driving the logged-in UI.
    gatewayMock.hasStoredSession.mockImplementation(async () => gatewayMock.hasStoredTokens())
    applyGatewayLoginTokensMock.mockImplementation(async (_token, options) => {
      options.onCommit()
      settingsState.setGatewayCredentialStatus('valid')
      return { ok: true, accessToken: 'new-access-token', models: [] }
    })
    settingsState.modelCredentialStatus = 'unknown'
    settingsState.pinnedModelsByProvider = {}
    apiKeyState.key = 'stale-access-token'
    // Reset once-queues from other tests, then restore the default read.
    loadApiKeyMock.mockReset()
    loadApiKeyMock.mockImplementation(async () => apiKeyState.key)
    // The store is a plain object here — mirror the write so the component
    // sees the state change it just made.
    settingsState.setGatewayCredentialStatus.mockImplementation((status: CredentialStatus) => {
      settingsState.modelCredentialStatus = status
    })
    useI18nStore.setState({ locale: 'en-US' })
  })

  it('offers only a re-login action when the session expired', async () => {
    settingsState.modelCredentialStatus = 'expired'

    render(<LLMGatewayCard isExpanded onToggle={() => {}} />)

    await waitFor(() => {
      expect(screen.getByText('Login expired')).toBeTruthy()
    })
    await waitForLoggedInPanel()
    expect(screen.getByRole('button', { name: 'Log in again' })).toBeTruthy()
    // Refreshing a dead session can only fail again.
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull()
    // Logging out would throw away a credential the user can restore by
    // logging in again — re-login alone must be offered.
    expect(screen.queryByRole('button', { name: 'Log out' })).toBeNull()
  })

  it('keeps the normal refresh action while the credential is valid', async () => {
    settingsState.modelCredentialStatus = 'valid'

    render(<LLMGatewayCard isExpanded onToggle={() => {}} />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy()
    })
    expect(screen.getByText('Logged in')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Log in again' })).toBeNull()
  })

  it('offers a re-login when the auth layer reports no credential while a key row survives', async () => {
    // The token pair was purged when the session expired but the api-key row
    // survived — the card must treat this as a dead session, not as a live
    // login (no "Log out" — there is nothing left to log out of).
    settingsState.modelCredentialStatus = 'missing'
    apiKeyState.key = 'stale-access-token'

    render(<LLMGatewayCard isExpanded onToggle={() => {}} />)

    await waitFor(() => {
      expect(screen.getByText('Login expired')).toBeTruthy()
    })
    await waitForLoggedInPanel()
    expect(screen.getByRole('button', { name: 'Log in again' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Log out' })).toBeNull()
    expect(screen.queryByText('Logged in')).toBeNull()
  })

  it('runs the device code flow when the user asks to log in again', async () => {
    settingsState.modelCredentialStatus = 'expired'
    // The flow stays pending — the card must show the user code meanwhile.
    gatewayMock.performDeviceCodeFlow.mockImplementationOnce(
      (
        _baseURL: string,
        _clientId: string,
        onState?: (state: { status: string; userCode?: string }) => void
      ) => {
        onState?.({ status: 'waiting', userCode: 'ABCD-1234' })
        // The flow stays pending for the rest of the test.
        return new Promise<never>(() => {})
      }
    )

    const user = userEvent.setup()
    render(<LLMGatewayCard isExpanded onToggle={() => {}} />)

    await waitForLoggedInPanel()
    await user.click(screen.getByRole('button', { name: 'Log in again' }))

    await waitFor(() => {
      expect(gatewayMock.performDeviceCodeFlow).toHaveBeenCalledTimes(1)
    })
    expect(screen.getByText('ABCD-1234')).toBeTruthy()
  })

  it('returns to the logged-in state after a successful re-login', async () => {
    settingsState.modelCredentialStatus = 'expired'

    const user = userEvent.setup()
    render(<LLMGatewayCard isExpanded onToggle={() => {}} />)

    await waitForLoggedInPanel()
    await user.click(screen.getByRole('button', { name: 'Log in again' }))

    await waitFor(() => {
      expect(settingsState.setGatewayCredentialStatus).toHaveBeenCalledWith('valid')
    })
    expect(applyGatewayLoginTokensMock).toHaveBeenCalledWith(
      'new-access-token',
      expect.objectContaining({ onCommit: expect.any(Function) })
    )
    expect(gatewayMock.persistDeviceLoginTokens).toHaveBeenCalled()
    await waitFor(() => {
      expect(screen.getByText('Logged in')).toBeTruthy()
    })
    expect(screen.queryByText('Login expired')).toBeNull()
  })

  it('rejects the login confirmation when a concurrent logout purges the shared session', async () => {
    // Sourcery (PR #128): the freshness re-read must consult SHARED
    // credential state, not the tab-local modelCredentialStatus field —
    // that field is excluded from the cross-tab settings snapshots, so a
    // logout committing in ANOTHER tab leaves a stale 'valid' here and the
    // old check accepted it. The shared state is the token pair (#277): the
    // re-read runs INSIDE the credential lock against it, so a logout that
    // committed before it wins and the login must surface the auth failure
    // instead of repainting "Logged in" over purged credentials.
    settingsState.modelCredentialStatus = 'expired'
    applyGatewayLoginTokensMock.mockImplementation(async (_token, options) => {
      options.onCommit()
      // Simulate the concurrent logout committing FIRST (it holds the same
      // lock): `clearStoredTokens` wipes the shared token pair, while the
      // tab-local status field — excluded from cross-tab sync — still
      // carries whatever this tab last saw.
      gatewayMock.hasStoredTokens.mockReturnValue(false)
      return { ok: true, accessToken: 'new-access-token', models: [] }
    })

    const user = userEvent.setup()
    render(<LLMGatewayCard isExpanded onToggle={() => {}} />)

    await waitForLoggedInPanel()
    await user.click(screen.getByRole('button', { name: 'Log in again' }))

    await waitFor(() => {
      expect(screen.getByText('Authentication failed')).toBeTruthy()
    })
    expect(screen.queryByText('Logged in')).toBeNull()
    // The stale 'valid' write must NOT have happened after the logout's
    // purge.
    expect(settingsState.setGatewayCredentialStatus).not.toHaveBeenCalledWith('valid')
  })

  it('rejects the login when a concurrent logout purged the shared token cache before the freshness guard', async () => {
    // The pre-lock direction of the same bug: another tab's logout wiped
    // the shared llm-gateway-tokens cache before this tab's guard ran, but
    // the old check consulted the tab-local status field (stale 'valid'),
    // so the login painted "Logged in" over purged credentials.
    settingsState.modelCredentialStatus = 'expired'
    applyGatewayLoginTokensMock.mockImplementation(async (_token, options) => {
      options.onCommit()
      gatewayMock.hasStoredTokens.mockReturnValue(false)
      return { ok: true, accessToken: 'new-access-token', models: [] }
    })

    const user = userEvent.setup()
    render(<LLMGatewayCard isExpanded onToggle={() => {}} />)

    await waitForLoggedInPanel()
    await user.click(screen.getByRole('button', { name: 'Log in again' }))

    await waitFor(() => {
      expect(screen.getByText('Authentication failed')).toBeTruthy()
    })
    expect(screen.queryByText('Logged in')).toBeNull()
  })

  it('accepts the login confirmation when only the tab-local status is stale but the shared credentials are live', async () => {
    // The inverse staleness direction: another tab's login committed (the
    // shared token cache + access shadow are live), but this tab's status
    // field still reads 'missing' because it is not synced cross-tab. The
    // shared-state re-read must keep this login's confirmation instead of
    // rejecting live credentials.
    settingsState.modelCredentialStatus = 'expired'
    applyGatewayLoginTokensMock.mockImplementation(async (_token, options) => {
      options.onCommit()
      // The stale tab-local field keeps saying 'missing' — the verdict must
      // come from the shared state, which stays live.
      settingsState.modelCredentialStatus = 'missing'
      return { ok: true, accessToken: 'new-access-token', models: [] }
    })

    const user = userEvent.setup()
    render(<LLMGatewayCard isExpanded onToggle={() => {}} />)

    await waitForLoggedInPanel()
    await user.click(screen.getByRole('button', { name: 'Log in again' }))

    await waitFor(() => {
      expect(screen.getByText('Logged in')).toBeTruthy()
    })
    expect(screen.queryByText('Authentication failed')).toBeNull()
  })

  it('keeps the logged-in UI when a concurrent login commits shared credentials before the logout in-lock re-read', async () => {
    // Sourcery (PR #128): the logout's in-lock supersession check read the
    // tab-local modelCredentialStatus — not synced cross-tab, so another
    // tab's committed login stayed invisible here and the logout cleared
    // the card over a live session. The check now re-reads the SHARED
    // token cache + access shadow inside the credential lock: their
    // survival means a newer login won.
    settingsState.modelCredentialStatus = 'valid'
    gatewayMock.logoutGateway.mockImplementation(async () => {
      // The purge removed the shared credentials...
      gatewayMock.hasStoredTokens.mockReturnValue(false)
      apiKeyState.key = null
      // The out-of-lock freshness read below sees the purge (the queue's
      // first `once` returns null)...
      loadApiKeyMock.mockImplementationOnce(async () => null)
      // ...and the concurrent login commits right after it (it queued on
      // the same credential lock), repopulating the shared token cache and
      // shadow — so the IN-LOCK re-read sees the newer session (the
      // queue's second `once` returns the new key).
      gatewayMock.hasStoredTokens.mockReturnValue(true)
      loadApiKeyMock.mockImplementationOnce(async () => 'newer-login-access-token')
    })

    const user = userEvent.setup()
    render(<LLMGatewayCard isExpanded onToggle={() => {}} />)

    await waitForLoggedInPanel()
    await user.click(screen.getByRole('button', { name: 'Log out' }))

    await waitFor(() => {
      expect(screen.getByText('Logged in')).toBeTruthy()
    })
    // The logout must not have cleared the newer login's state.
    expect(settingsState.setGatewayCredentialStatus).not.toHaveBeenCalledWith('missing')
    expect(screen.queryByText('Login expired')).toBeNull()
  })

  it('keeps the logged-in panel (and the logout retry) reachable after a failed purge', async () => {
    // Sourcery: a failed logout purge sets authState.status='error', which
    // made isDeviceFlowActive true and swapped the card body for the
    // device-flow auth panel — where no logout button exists. The user was
    // locked out of retrying the purge even though the credential survived.
    // The purge-error state must keep the NORMAL panel visible so the
    // logout action can be retried.
    settingsState.modelCredentialStatus = 'valid'
    gatewayMock.logoutGateway.mockRejectedValue(new Error('storage outage during purge'))
    // The post-failure badge re-derivation reads the live stores: a
    // surviving credential keeps the card logged in.
    gatewayMock.hasStoredTokens.mockReturnValue(true)
    apiKeyState.key = 'surviving-access-token'
    // The card's post-expand auto-fetch runs getValidAccessToken against the
    // REAL llm-gateway-auth module (only the card's own imports are mocked):
    // seed the token cache so the auto-fetch stays on its happy path and
    // cannot clobber the card's state while the purge-failure assertion is
    // in flight.
    localStorage.setItem(
      'llm-gateway-tokens',
      JSON.stringify({
        access_token: 'surviving-access-token',
        refresh_token: 'surviving-refresh-token',
        access_expires_at: Date.now() + 3600_000,
        refresh_expires_at: Date.now() + 3600_000,
        client_id: 'test-client-id',
        base_url: 'https://ai.jianguoyun.com',
      })
    )

    const user = userEvent.setup()
    render(<LLMGatewayCard isExpanded onToggle={() => {}} />)

    await waitForLoggedInPanel()
    await user.click(screen.getByRole('button', { name: 'Log out' }))

    await waitFor(() => {
      expect(gatewayMock.logoutGateway).toHaveBeenCalledTimes(1)
    })
    // The normal logged-in panel must survive the purge failure — the
    // logout button stays clickable for the retry.
    await waitForLoggedInPanel()
    expect(screen.getByRole('button', { name: 'Log out' })).toBeTruthy()
    // The device-flow auth panel must NOT have taken over the card body.
    expect(screen.queryByText('Authentication failed')).toBeNull()
  })

  it('downgrades the registered catalog to unknown when the /models refresh times out', async () => {
    // Sourcery round 9 (PR #150), "Timeout leaves stale catalog
    // authoritative": a SUCCESSFUL catalog is already registered ('ready' —
    // e.g. the startup restore via updateGatewayModels) and a later card
    // refresh TIMES OUT. Leaving the registry untouched kept the outdated
    // model IDs 'ready' for the whole outage — reconciliation and the
    // stale-pin sweep kept trusting them. The catch must degrade the
    // registry status to 'failed' (unknown, keeping the model list).
    settingsState.modelCredentialStatus = 'valid'
    gatewayMock.getProviderCatalogStatus.mockReturnValue('ready')
    gatewayMock.fetchGatewayModels.mockRejectedValueOnce(
      new DOMException('The operation was aborted due to timeout.', 'TimeoutError')
    )

    render(<LLMGatewayCard isExpanded onToggle={() => {}} />)

    await waitFor(() => {
      expect(gatewayMock.registerGatewayModels).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ id: 'glm-5.2' })]),
        'failed',
        expect.any(Number)
      )
    })
  })

  it('keeps the last known models in the settings card after a failed refresh', async () => {
    settingsState.modelCredentialStatus = 'valid'
    gatewayMock.fetchGatewayModels.mockResolvedValueOnce({ models: [], status: 'failed' })

    render(<LLMGatewayCard isExpanded onToggle={() => {}} />)

    await waitFor(() => expect(gatewayMock.registerGatewayModels).toHaveBeenCalled())
    expect(getModelsForProvider('llm-gateway').map((model) => model.id)).toEqual(['glm-5.2'])
    expect(screen.getByRole('button', { name: 'Add from model library' })).toBeDisabled()
    expect(settingsState.pinModel).not.toHaveBeenCalled()
  })

  it('does not offer cached models for pinning after a successful empty response', async () => {
    settingsState.modelCredentialStatus = 'valid'
    gatewayMock.fetchGatewayModels.mockResolvedValueOnce({ models: [], status: 'empty' })

    render(<LLMGatewayCard isExpanded onToggle={() => {}} />)

    await waitFor(() =>
      expect(gatewayMock.registerGatewayModels).toHaveBeenCalledWith(
        [],
        'empty',
        expect.any(Number)
      )
    )
    expect(getModelsForProvider('llm-gateway').map((model) => model.id)).toEqual(['glm-5.2'])
    expect(screen.getByRole('button', { name: 'Add from model library' })).toBeDisabled()
  })

  it('downgrades the catalog when token refresh temporarily returns no token', async () => {
    settingsState.modelCredentialStatus = 'valid'
    gatewayMock.getValidAccessToken.mockResolvedValueOnce(null)

    render(<LLMGatewayCard isExpanded onToggle={() => {}} />)

    await waitFor(() => {
      expect(gatewayMock.registerGatewayModels).toHaveBeenCalledWith(
        [],
        'failed',
        expect.any(Number)
      )
    })
    expect(getModelsForProvider('llm-gateway').map((model) => model.id)).toEqual(['glm-5.2'])
    expect(gatewayMock.prepareGatewayModels).not.toHaveBeenCalled()
  })

  it('also downgrades a prior authoritative-empty catalog when the /models refresh times out', async () => {
    // Sourcery round 9 (PR #150), 🟠 "Gateway outage keeps stale empty
    // status": a prior successful EMPTY catalog ('empty') is authoritative —
    // discovery sweeps its seen pins and reconciles off it. The timeout must
    // strip that authority too, not only a 'ready' one.
    settingsState.modelCredentialStatus = 'valid'
    gatewayMock.getProviderCatalogStatus.mockReturnValue('empty')
    gatewayMock.fetchGatewayModels.mockRejectedValueOnce(
      new DOMException('The operation was aborted due to timeout.', 'TimeoutError')
    )

    render(<LLMGatewayCard isExpanded onToggle={() => {}} />)

    await waitFor(() => {
      expect(gatewayMock.registerGatewayModels).toHaveBeenCalledWith(
        expect.anything(),
        'failed',
        expect.any(Number)
      )
    })
  })

  it('does not downgrade a newer catalog when an older card refresh times out', async () => {
    settingsState.modelCredentialStatus = 'valid'
    let rejectOld!: (error: Error) => void
    gatewayMock.prepareGatewayModels.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectOld = reject
        })
    )

    render(<LLMGatewayCard isExpanded onToggle={() => {}} />)
    await waitFor(() => expect(gatewayMock.catalogVersion).toBe(1))
    await waitFor(() => expect(rejectOld).toBeTypeOf('function'))
    gatewayMock.catalogVersion = 2
    await act(async () => {
      rejectOld(new Error('timeout'))
    })

    expect(gatewayMock.registerGatewayModels).not.toHaveBeenCalled()
  })

  it('keeps a superseded successful card result when a newer refresh has no models', async () => {
    settingsState.modelCredentialStatus = 'valid'
    unregisterDynamicProvider('llm-gateway')
    gatewayMock.getProviderCatalogStatus.mockReturnValue('failed')
    let resolveOld!: (result: {
      models: Array<{ id: string; name: string; capabilities: readonly ['code'] }>
      status: 'ready'
      authGeneration: number
    }) => void
    gatewayMock.prepareGatewayModels.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve
        })
    )

    render(<LLMGatewayCard isExpanded onToggle={() => {}} />)
    await waitFor(() => expect(gatewayMock.catalogVersion).toBe(1))
    gatewayMock.catalogVersion = 2
    await act(async () =>
      resolveOld({
        models: [{ id: 'older-model', name: 'Older', capabilities: ['code'] }],
        status: 'ready',
        authGeneration: 0,
      })
    )

    await waitFor(() =>
      expect(getModelsForProvider('llm-gateway').map((model) => model.id)).toEqual(['older-model'])
    )
    expect(gatewayMock.registerGatewayModels).not.toHaveBeenCalled()
  })

  it('downgrades the catalog when a retried discovery fails after token refresh', async () => {
    settingsState.modelCredentialStatus = 'valid'
    gatewayMock.getProviderCatalogStatus.mockReturnValue('ready')
    gatewayMock.prepareGatewayModels.mockImplementationOnce(
      async (_token, _signal, _recover, onAuthGenerationChange) => {
        gatewayMock.authGeneration++
        onAuthGenerationChange(gatewayMock.authGeneration)
        throw new Error('retry failed')
      }
    )

    render(<LLMGatewayCard isExpanded onToggle={() => {}} />)

    await waitFor(() =>
      expect(gatewayMock.registerGatewayModels).toHaveBeenCalledWith(
        expect.anything(),
        'failed',
        expect.any(Number)
      )
    )
  })
})

// ============================================================================
// Console-style credit panel (GatewayCreditPanel in ProviderManager.tsx)
// ============================================================================

/** Minimal RateLimitsResponse factory — shape mirrors the real payload.
 *  The panel itself only reads available_credit + credit_usage. */
function rateLimitsPayload(
  overrides: {
    available_credit?: number
    credit_usage?: Record<string, unknown>
    monthly_claim?: Record<string, unknown> | null
  } = {}
) {
  return {
    uid: 'user-1',
    available_credit: overrides.available_credit ?? 450,
    credit_usage: (overrides.credit_usage ?? {
      topup_packages: [],
      bonus_packages: [],
    }) as never,
    ...(overrides.monthly_claim === null
      ? {}
      : {
          monthly_claim: overrides.monthly_claim ?? { claim_month: '2026-12', status: 'claimed' },
        }),
  } as never
}

function makePkg(id: string, overrides: Record<string, unknown> = {}) {
  return {
    package_id: id,
    source_type: 'payment',
    total_credit: 1000,
    used_credit: null,
    remaining_credit: 100,
    remaining_percentage: 10,
    expires_at: '2027-01-01T00:00:00+08:00',
    status: 'active',
    ...overrides,
  }
}

async function renderCardWithRateLimits(payload: unknown) {
  gatewayMock.fetchGatewayRateLimits.mockImplementation(async () => payload as never)
  settingsState.modelCredentialStatus = 'valid'
  render(<LLMGatewayCard isExpanded onToggle={() => {}} />)
  // The panel renders after the async rate-limits query resolves.
  await screen.findByText('Available credits')
}

describe('LLMGatewayCard credit panel (console-style summary)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    unregisterDynamicProvider('llm-gateway')
    registerDynamicProvider(
      'llm-gateway',
      { baseURL: 'https://ai.jianguoyun.com/v1', modelName: 'glm-5.2', headers: {} },
      {
        category: 'chinese',
        displayName: 'Nutstore AI',
        models: [{ id: 'glm-5.2', name: 'GLM', capabilities: ['code'], contextWindow: 200_000 }],
        catalogStatus: 'ready',
      }
    )
    gatewayMock.hasStoredTokens.mockReturnValue(true)
    gatewayMock.hasStoredSession.mockImplementation(async () => true)
    gatewayMock.getGatewayCredentialStatus.mockReturnValue('valid')
    useI18nStore.setState({ locale: 'en-US' })
  })

  it('groups sources: sums remaining per array and quotes the earliest expiry', async () => {
    await renderCardWithRateLimits(
      rateLimitsPayload({
        available_credit: 3040 + 450,
        credit_usage: {
          topup_packages: [
            makePkg('t1', { remaining_credit: 2000, expires_at: '2027-11-05T00:00:00+08:00' }),
            makePkg('t2', { remaining_credit: 1040, expires_at: '2027-01-01T00:00:00+08:00' }),
          ],
          bonus_packages: [
            makePkg('b1', {
              source_type: 'monthly_claim',
              remaining_credit: 450,
              expires_at: '2027-01-01T00:00:00+08:00',
            }),
          ],
        },
      })
    )

    // Purchased row: summed remainders (2000 + 1040), not per-pack labels.
    expect(screen.getByText('Purchased credits')).toBeTruthy()
    expect(screen.getByText('3,040')).toBeTruthy()
    // Bonus row: the claimed reward pack sum.
    expect(screen.getByText('Platform bonus credits')).toBeTruthy()
    expect(screen.getByText('450')).toBeTruthy()
    // Date-only earliest expiry per row, Shanghai-calendar (t2 is earliest).
    expect(screen.getAllByText(/Earliest expiry:/).length).toBe(2)
    // Per-pack labels and progress-bar fractions are gone.
    expect(screen.queryByText('Credit pack 1')).toBeNull()
    expect(screen.queryByText('Bonus pack 1')).toBeNull()
  })

  it('shows per-source empty phrases when a source has no active packs', async () => {
    await renderCardWithRateLimits(
      rateLimitsPayload({
        available_credit: 0,
        credit_usage: { topup_packages: [], bonus_packages: [] },
      })
    )

    expect(screen.getByText('No active credit packs')).toBeTruthy()
    expect(screen.getByText('No active bonus credits')).toBeTruthy()
    // Nothing to sum → no catch-all row either (0 - 0 stays hidden).
    expect(screen.queryByText('Other credits')).toBeNull()
  })

  it('hides the legacy monthly package unless active with remaining credit', async () => {
    await renderCardWithRateLimits(
      rateLimitsPayload({
        credit_usage: {
          monthly: makePkg('m', { status: 'disabled', total_credit: 0, remaining_credit: 0 }),
          topup_packages: [],
          bonus_packages: [],
        },
      })
    )

    expect(screen.queryByText('Monthly quota')).toBeNull()
  })

  it('renders an Other credits catch-all row when the balance exceeds known sources', async () => {
    // available_credit (494) > topup 49 → 445 must surface as "other".
    await renderCardWithRateLimits(
      rateLimitsPayload({
        available_credit: 494,
        credit_usage: {
          topup_packages: [makePkg('t1', { remaining_credit: 49 })],
          bonus_packages: [],
        },
      })
    )

    expect(screen.getByText('Other credits')).toBeTruthy()
    expect(screen.getByText('445')).toBeTruthy()
  })

  it('hides the catch-all row when the gap is negative (debt side)', async () => {
    await renderCardWithRateLimits(
      rateLimitsPayload({
        available_credit: 50,
        credit_usage: {
          topup_packages: [makePkg('t1', { remaining_credit: 450 })],
          bonus_packages: [],
        },
      })
    )

    expect(screen.queryByText('Other credits')).toBeNull()
  })
})

/**
 * The settings claim flow and the composer banners share one reading of
 * /v1/rate-limits (the composer goes through gateway-rate-limits-cache). A
 * claim made HERE changes the balance just as much as one made in the
 * composer, so the shared cache must be invalidated — otherwise a mounted
 * CreditShortageBanner keeps showing the pre-claim low-balance warning and a
 * mounted claim prompt stays actionable until an unrelated edge re-queries.
 */
describe('LLMGatewayCard monthly claim → shared cache invalidation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    unregisterDynamicProvider('llm-gateway')
    registerDynamicProvider(
      'llm-gateway',
      { baseURL: 'https://ai.jianguoyun.com/v1', modelName: 'glm-5.2', headers: {} },
      {
        category: 'chinese',
        displayName: 'Nutstore AI',
        models: [{ id: 'glm-5.2', name: 'GLM', capabilities: ['code'], contextWindow: 200_000 }],
        catalogStatus: 'ready',
      }
    )
    gatewayMock.hasStoredTokens.mockReturnValue(true)
    gatewayMock.hasStoredSession.mockImplementation(async () => true)
    gatewayMock.getGatewayCredentialStatus.mockReturnValue('valid')
    settingsState.modelCredentialStatus = 'valid'
    useI18nStore.setState({ locale: 'en-US' })
  })

  it('invalidates the shared cache after a successful claim', async () => {
    gatewayMock.submitMonthlyClaim.mockResolvedValueOnce({
      receipt: { claim_month: '2026-12', credited_credit: 100 },
    } as never)
    await renderCardWithRateLimits(
      rateLimitsPayload({
        monthly_claim: { claim_month: '2026-12', status: 'not_claimed', claimable_credit: 100 },
      })
    )

    expect(cacheMock.invalidateGatewayRateLimits).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Claim now' }))

    await screen.findByText('Claimed 100 credits')
    expect(cacheMock.invalidateGatewayRateLimits).toHaveBeenCalledTimes(1)

    // ORDER matters, not just the call. Invalidating BEFORE the submit resolves
    // would drop the cache and then let the still-in-flight pre-claim request
    // repopulate it, leaving the mounted banners stale after the claim. Assert
    // the invalidation happened only after the submission settled.
    expect(invalidationOrder()).toBe('submit-then-invalidate')
  })

  it('invalidates the shared cache after the expired-month retry claim', async () => {
    await renderCardWithRateLimits(
      rateLimitsPayload({
        monthly_claim: { claim_month: '2026-11', status: 'not_claimed', claimable_credit: 100 },
      })
    )

    // First submit hits the month rollover; the card re-reads (new month) and
    // the retry succeeds.
    gatewayMock.submitMonthlyClaim.mockResolvedValueOnce({
      kind: 'expired',
    } as never)
    gatewayMock.fetchGatewayRateLimits.mockResolvedValueOnce(
      rateLimitsPayload({
        monthly_claim: { claim_month: '2026-12', status: 'not_claimed', claimable_credit: 100 },
      })
    )
    gatewayMock.submitMonthlyClaim.mockResolvedValueOnce({
      receipt: { claim_month: '2026-12', credited_credit: 100 },
    } as never)

    await userEvent.click(screen.getByRole('button', { name: 'Claim now' }))

    await screen.findByText('Claimed 100 credits')
    expect(gatewayMock.submitMonthlyClaim).toHaveBeenCalledTimes(2)
    expect(cacheMock.invalidateGatewayRateLimits).toHaveBeenCalledTimes(1)

    // Same ordering contract as the happy path: the invalidation must follow the
    // SUCCESSFUL (second) submit, not the failed rollover attempt.
    expect(invalidationOrder()).toBe('submit-then-invalidate')
  })
})

/**
 * The card's reads must go through the shared cache, but not all of them
 * identically: the auto-load on expand should SHARE (that is the whole point of
 * the cache), while the Refresh button and the post-claim re-read must FORCE
 * (they exist to get data newer than what is on screen).
 */
describe('LLMGatewayCard rate-limits reads go through the shared cache', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    unregisterDynamicProvider('llm-gateway')
    registerDynamicProvider(
      'llm-gateway',
      { baseURL: 'https://ai.jianguoyun.com/v1', modelName: 'glm-5.2', headers: {} },
      {
        category: 'chinese',
        displayName: 'Nutstore AI',
        models: [{ id: 'glm-5.2', name: 'GLM', capabilities: ['code'], contextWindow: 200_000 }],
        catalogStatus: 'ready',
      }
    )
    gatewayMock.hasStoredTokens.mockReturnValue(true)
    gatewayMock.hasStoredSession.mockImplementation(async () => true)
    gatewayMock.getGatewayCredentialStatus.mockReturnValue('valid')
    settingsState.modelCredentialStatus = 'valid'
    useI18nStore.setState({ locale: 'en-US' })
  })

  it('auto-loads on expand WITHOUT forcing (shares the cached reading)', async () => {
    cacheReads.length = 0
    await renderCardWithRateLimits(
      rateLimitsPayload({
        monthly_claim: { claim_month: '2026-12', status: 'claimed' },
      })
    )

    // The auto-load must not ask for fresh data — that is the whole reason the
    // shared cache exists. Asserted on the recorded OPTIONS rather than the
    // provider spy, because the real cache consumes `refresh` and calls the
    // provider with no arguments.
    expect(cacheReads.length).toBeGreaterThan(0)
    expect(cacheReads.every((options) => options?.refresh !== true)).toBe(true)
  })

  it('forces a fresh read when the user clicks Refresh', async () => {
    await renderCardWithRateLimits(
      rateLimitsPayload({
        monthly_claim: { claim_month: '2026-12', status: 'claimed' },
      })
    )
    cacheReads.length = 0

    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))

    // `{ refresh: true }` is what tells the cache to bypass the TTL. Without it
    // the button would be a no-op for up to 5 seconds after the auto-load.
    expect(cacheReads).toContainEqual({ refresh: true })
  })
})
